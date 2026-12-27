import { Effect, FileSystem, Path, Schema } from "effect";
import { makeStart, type Params, Thrown } from "./browser.ts";
import { failed, Read, Size } from "./contract.ts";
import { ANSWER, READ, SCROLL, SHOWS } from "./scripts.ts";

const { Boolean, optionalKey, String: Text, Struct, Unknown } = Schema;
const World = Struct({ executionContextId: Schema.Int });
const Navigated = Struct({
  errorText: optionalKey(Text),
  isDownload: optionalKey(Boolean),
});
const Shot = Struct({ data: Schema.Uint8ArrayFromBase64 });

const MOST = 50;
const LONGEST = 30_000;
/** All sizes are in pixels. Many models take no picture that is higher. */
const HIGHEST = 8000;
const PHONE = 500;
const heightOf = (width: number) => (width < PHONE ? 844 : 800);

const show = (one: (typeof Thrown.Type)["exception"]) =>
  String(one?.description ?? one?.value);
/** What went wrong, or what the page wanted. */
const NOTES: Readonly<Record<string, (params: Params) => string>> = {
  "Page.windowOpen": ({ url = "" }) => `New window: ${url}`,
  "Page.downloadWillBegin": ({ url = "" }) => `Download: ${url}`,
  "Runtime.consoleAPICalled": ({ type = "", args = [] }) =>
    /^(?:error|assert)$/u.test(type) ? args.map(show).join(" ") : "",
  "Runtime.exceptionThrown": ({ exceptionDetails: one }) =>
    `${one?.text ?? ""} ${show(one?.exception)}`,
  "Log.entryAdded": ({ entry }) =>
    entry?.level === "error" ? `${entry.text} ${entry.url ?? ""}` : "",
};
/** Nothing here tells when these end: a stream, the script of a worker, a frame in another process. */
const isEndless = ({ type = "", requestId = "" }: Params, isOther: boolean) =>
  type === "Document"
    ? isOther
    : /^(?:EventSource|Media|Ping)$/u.test(type) || !requestId.includes(".");
const NO_PAGE = /^(?:application\/pdf|audio|image\/(?!svg)|video)/u;
const Found = Struct({ ...Read.fields, type: Text });

/** Make a function that opens a browser with one empty page, until the scope ends. */
export const makeOpenBrowser = Effect.gen(function* () {
  const start = yield* makeStart;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;

  return Effect.fnUntraced(function* () {
    const log = new Set<string>();
    /** The requests that did not end, each with its frame. */
    const loading = new Map<string, string | undefined>();
    const now = { requests: 0, ready: true, status: 0, site: "", more: false };
    let latest = "";
    const onRequest = (params: Params) => {
      const { requestId = "", type, frameId: frame, request } = params;
      const site = URL.parse(request?.url ?? "")?.origin ?? "";
      now.requests += 1;
      if (type === "Document" && frame === frameId) {
        latest = requestId;
        now.site = site;
        now.status = 0;
      }
      if (isEndless(params, site !== now.site)) {
        loading.delete(requestId);
      } else {
        loading.set(requestId, frame);
      }
    };
    const { ask, frameId } = yield* start((method, params) => {
      const note = NOTES[method]?.(params) ?? "";
      // A page can write to its console for ever.
      if (note !== "" && log.size <= MOST) {
        log.add(note.slice(0, 2000));
      }
      if (method === "Network.requestWillBeSent") {
        onRequest(params);
      } else if (method.startsWith("Network.loadingF")) {
        loading.delete(params.requestId ?? "");
      } else if (method === "Page.frameDetached") {
        // It is gone, or in another process now.
        loading.forEach(
          (frame, id) => frame === params.frameId && loading.delete(id),
        );
      } else if (method === "Runtime.executionContextsCleared") {
        // A new page is there, and nothing tells that the requests of the old one are over.
        loading.forEach((_, id) => id !== latest && loading.delete(id));
      } else if (params.type === "Document" && params.frameId === frameId) {
        now.status = params.response?.status ?? 0;
      }
    });
    yield* ask("Browser.setDownloadBehavior", { behavior: "deny" }, Unknown);
    for (const domain of ["Page", "Runtime", "Network", "Log"]) {
      yield* ask(`${domain}.enable`, {}, Unknown);
    }
    const first = { source: ANSWER };
    yield* ask("Page.addScriptToEvaluateOnNewDocument", first, Unknown);

    /** Call a function in a world of its own, so that no script of the page can change what it uses. */
    const evaluate = Effect.fnUntraced(function* <A>(
      script: string,
      result: Schema.Codec<A, unknown>,
      ...args: ReadonlyArray<unknown>
    ) {
      const where = { frameId, worldName: "suco" };
      const call = {
        ...(yield* ask("Page.createIsolatedWorld", where, World)),
        functionDeclaration: script,
        arguments: args.map((value) => ({ value })),
        awaitPromise: true,
        returnByValue: true,
      };
      const Called = Struct({
        result: Struct({ value: optionalKey(result) }),
        exceptionDetails: optionalKey(Thrown),
      });
      const called = yield* ask("Runtime.callFunctionOn", call, Called);
      const { value } = called.result;
      return value === undefined
        ? yield* failed(show(called.exceptionDetails?.exception))
        : value;
    });
    /** Ask again until it is so. If the time is up before that, the page is not ready. */
    const until = (seconds: number) => (work: Effect.Effect<boolean>) =>
      work.pipe(
        Effect.repeat({ until: (isSo) => isSo }),
        Effect.timeoutOrElse({
          duration: `${seconds} seconds`,
          orElse: () => Effect.sync(() => (now.ready = false)),
        }),
      );
    /** Wait for a moment when nothing loads for half a second. */
    const settle = Effect.suspend(() => {
      const before = now.requests;
      return Effect.sleep("500 millis").pipe(
        Effect.map(() => loading.size === 0 && now.requests === before),
      );
    }).pipe(until(10));

    return {
      settle,
      waitFor: (text: string) =>
        evaluate(SHOWS, Boolean, text).pipe(
          // While the page goes to another one, there is nothing to ask.
          Effect.orElseSucceed(() => false),
          Effect.delay("200 millis"),
          until(15),
        ),
      open: Effect.fnUntraced(function* (url: string, width: number) {
        const size = { width, height: heightOf(width), deviceScaleFactor: 1 };
        const screen = { ...size, mobile: width < PHONE };
        yield* ask("Emulation.setDeviceMetricsOverride", screen, Unknown);
        const went = yield* ask("Page.navigate", { url }, Navigated, 30);
        const { errorText = "", isDownload } = went;
        // With the first one, the browser shows a page that tells the status.
        if (!["net::ERR_HTTP_RESPONSE_CODE_FAILURE", ""].includes(errorText)) {
          const why = isDownload ? "it is a download" : errorText;
          const status = now.status || "none";
          return yield* failed(
            `${url} did not open: ${why}. HTTP status: ${status}`,
          );
        }
      }),
      /** What the page shows, from this character on. */
      look: Effect.fnUntraced(function* (from: number) {
        const end = from + LONGEST;
        const { type, ...page } = yield* evaluate(READ, Found, from, end);
        if (NO_PAGE.test(type)) {
          return yield* failed(`${page.url} is ${type}, and no web page`);
        }
        now.more = page.frames.length > MOST;
        const frames = page.frames.slice(0, MOST);
        return { ...page, frames, truncated: page.length > end };
      }),
      /** How it went until now, for all that was opened. */
      readLog: () => ({
        ready: now.ready,
        log: [...log].slice(0, MOST),
        more: now.more || log.size > MOST,
      }),
      /** Save a picture of the screen, or of the whole page. */
      shoot: Effect.fnUntraced(
        function* (width: number, isWhole: boolean) {
          yield* evaluate(SCROLL, Size, isWhole ? HIGHEST : 0);
          yield* settle;
          // The page can have grown after somebody went down.
          const page = yield* evaluate(SCROLL, Size, 0);
          const whole = Math.min(page.pageHeight, HIGHEST);
          const size = { width, height: isWhole ? whole : heightOf(width) };
          const params = {
            // A picture without loss can be too large for a model.
            format: "jpeg",
            quality: 90,
            captureBeyondViewport: isWhole,
            clip: { x: 0, y: 0, scale: 1, ...size },
          };
          const command = "Page.captureScreenshot";
          const { data } = yield* ask(command, params, Shot, 30);
          const folder = yield* fs.makeTempDirectory({ prefix: "suco-page-" });
          const file = paths.join(folder, `${width}.jpg`);
          yield* fs.writeFile(file, data);
          return { file, ...size, ...page };
        },
        Effect.catchTag("PlatformError", ({ message }) => failed(message)),
      ),
    };
  });
});
