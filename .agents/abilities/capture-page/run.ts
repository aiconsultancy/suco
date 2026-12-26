import { Effect, FileSystem, Path, Schedule, Schema } from "effect";
import { FileExists } from "suco/files";
import { CapturePage, PageNotCaptured } from "./contract.ts";

const PATIENCE = "20 seconds";
// Without `url: false`, this can use the open browser of the user.
const BROWSER = { type: "chrome", url: false } as const;
const quote = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

export const CapturePageImplementation = CapturePage.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    return Effect.fn(
      function* ({ url, path, waitFor = "", width = 1280, height = 800 }) {
        const failed = (reason: string) =>
          PageNotCaptured.make({ url, reason });
        // oxlint-disable-next-line typescript/no-restricted-types -- Bun.WebView gives promises
        const ask = <A>(work: () => PromiseLike<A>) =>
          Effect.tryPromise({ try: work, catch: (e) => failed(String(e)) });
        // Bun keeps the browser for the next page, and stops it when Suco stops.
        const view = yield* Effect.acquireRelease(
          Effect.try({
            try: () => new Bun.WebView({ width, height, backend: BROWSER }),
            catch: (e) => failed(String(e)),
          }),
          (page) =>
            Effect.sync(() => {
              page.close();
            }),
        );
        yield* ask(() => view.navigate(url));
        // The size of the view counts the frame of a window, which the picture does not have.
        yield* ask(() =>
          view.cdp("Emulation.setDeviceMetricsOverride", {
            width,
            height,
            deviceScaleFactor: 1,
            mobile: false,
          }),
        );
        const text = yield* quote(waitFor).pipe(Effect.orDie);
        const isReady = ask(() =>
          view.evaluate<boolean>(
            `(document.body?.innerText ?? "").includes(${text})`,
          ),
        );
        yield* Effect.repeat(isReady, {
          until: (ready) => ready,
          schedule: Schedule.spaced("100 millis"),
        });
        const title = yield* ask(() => view.evaluate<string>("document.title"));
        const png = yield* ask(() => view.screenshot({ encoding: "buffer" }));
        const folder = paths.dirname(path);
        yield* fs
          .makeDirectory(folder, { recursive: true })
          .pipe(Effect.mapError(({ message }) => failed(message)));
        // It does not replace a file.
        yield* fs
          .writeFile(path, png, { flag: "wx" })
          .pipe(
            Effect.mapError(({ reason, message }) =>
              reason._tag === "AlreadyExists"
                ? FileExists.make({ path })
                : failed(message),
            ),
          );
        return { path, title };
      },
      Effect.scoped,
      (capture, { url, waitFor }) =>
        capture.pipe(
          Effect.timeoutOrElse({
            duration: PATIENCE,
            orElse: () =>
              PageNotCaptured.make({
                url,
                reason:
                  waitFor === undefined
                    ? `It did not load in ${PATIENCE}`
                    : `It did not show "${waitFor}" in ${PATIENCE}`,
              }),
          }),
        ),
    );
  }),
);
