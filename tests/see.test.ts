// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { ConfigProvider, Effect, FileSystem, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { RunLog } from "suco/runs";
import { CapturePage } from "../.agents/abilities/capture-page/contract.ts";
import { CapturePageImplementation } from "../.agents/abilities/capture-page/run.ts";
import { ReadTraces } from "../.agents/abilities/read-traces/contract.ts";
import { ReadTracesImplementation } from "../.agents/abilities/read-traces/run.ts";

/** Serve `answer` on a free port until the scope closes. */
const serve = (answer: (request: Request) => Response) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  ).pipe(
    Effect.map(({ port = 0 }) => ({ port, url: `http://127.0.0.1:${port}` })),
  );

const readTracesWith = (key: string) =>
  Effect.provide(
    ReadTraces,
    ReadTracesImplementation.layer.pipe(
      Layer.provide(RunLog.layerNoop),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({ ASPIRE_DASHBOARD_API_KEY: key }),
        ),
      ),
    ),
  );

const ID = "0123456789abcdef0123456789abcdef";
const span = (spanId: string, start: number, end: number, more: object) => ({
  traceId: ID,
  spanId,
  name: spanId,
  startTimeUnixNano: `${1798280820000 + start}000000`,
  endTimeUnixNano: `${1798280820000 + end}500000`,
  ...more,
});
const stringOf = (key: string, stringValue: string) => ({
  key,
  value: { stringValue },
});
/** An answer in the form of Aspire 17.0.1. */
const answerWith = (spans: ReadonlyArray<object>) =>
  Response.json({
    data: {
      resourceSpans: [
        {
          resource: {
            attributes: [
              stringOf("service.name", "shop"),
              { key: "service.instance.id", value: {} },
            ],
          },
          scopeSpans: [{ spans }],
        },
      ],
    },
    totalCount: 7,
  });
const failedWith = (message: string) => ({ status: { code: 2, message } });
const SPANS = [
  span("late", 30, 40, { parentSpanId: "first" }),
  // The clocks of two computers are not the same.
  span("early", -5, 5, { parentSpanId: "first", ...failedWith("no stock") }),
  span("deep", 11, 12, { parentSpanId: "early" }),
  span("egg", 61, 62, { parentSpanId: "hen" }),
  span("hen", 60, 61, { parentSpanId: "egg", ...failedWith("") }),
  span("first", 0, 50, {
    parentSpanId: "in-another-program",
    attributes: [stringOf("error.type", "OutOfStock")],
    ...failedWith("no stock"),
  }),
];
const service = "shop";
const TREE = [
  { name: "first", service, depth: 0, milliseconds: 50.5, error: "OutOfStock" },
  { name: "early", service, depth: 1, milliseconds: 10.5, error: "no stock" },
  { name: "deep", service, depth: 2, milliseconds: 1.5 },
  { name: "late", service, depth: 1, milliseconds: 10.5 },
  // These two say that each is above the other.
  { name: "hen", service, depth: 0, milliseconds: 1.5, error: "failed" },
  { name: "egg", service, depth: 1, milliseconds: 1.5 },
];
const idOf = (digit: string) => digit.repeat(32);

test("read-traces gives a tree, and its key to nobody else", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const asked: Array<string> = [];
      const stolen: Array<string> = [];
      const other = yield* serve(({ headers }) => {
        stolen.push(...headers.keys());
        return answerWith(SPANS);
      });
      const many = Array.from({ length: 250 }, (_, i) =>
        span(`${i}`, i, i, {}),
      );
      const answers: Readonly<Record<string, () => Response>> = {
        "": () => answerWith(SPANS),
        [`/${idOf("0")}`]: () => new Response(null, { status: 404 }),
        [`/${idOf("1")}`]: () => Response.redirect(other.url),
        [`/${idOf("2")}`]: () => answerWith(many),
        [`/${idOf("3")}`]: () =>
          Response.json({ title: "a bug" }, { status: 500 }),
      };
      const { port } = yield* serve(({ url, headers }) => {
        const { pathname, search } = new URL(url);
        asked.push(pathname + search);
        const answer = answers[pathname.replace("/api/telemetry/traces", "")];
        return headers.get("x-api-key") === "right"
          ? (answer?.() ?? new Response())
          : new Response(null, { status: 401 });
      });

      const readTraces = yield* readTracesWith("right");
      expect(yield* readTraces({ port, onlyFailed: true })).toEqual({
        total: 7,
        traces: [{ id: ID, spanCount: 6, spans: TREE }],
      });
      expect(asked).toEqual(["/api/telemetry/traces?limit=5&hasError=true"]);
      expect(yield* readTraces({ port, trace: idOf("0") })).toEqual({
        total: 0,
        traces: [],
      });
      const { traces } = yield* readTraces({ port, trace: idOf("2") });
      expect(
        traces.map(({ spanCount, spans }) => [spanCount, spans.length]),
      ).toEqual([[250, 200]]);

      for (const digit of ["1", "3"]) {
        const wrong = readTraces({ port, trace: idOf(digit) });
        expect((yield* Effect.flip(wrong))._tag).toBe("TracesUnreadable");
      }
      expect(stolen).toEqual([]);
      const shop = yield* serve(() => new Response("No", { status: 404 }));
      expect((yield* Effect.flip(readTraces({ port: shop.port }))).reason).toBe(
        "There is no Aspire dashboard on this port",
      );
      const withWrongKey = yield* readTracesWith("wrong");
      expect((yield* Effect.flip(withWrongKey({ port }))).reason).toContain(
        "ASPIRE_DASHBOARD_API_KEY",
      );
    }).pipe(Effect.scoped),
  ));

const hasBrowser = ["chromium", "google-chrome", "google-chrome-stable"].some(
  (name) => Bun.which(name) !== null,
);
const CHANGE = `document.body.innerText = 'It has "3" apples'; document.body.style.background = "green"`;
// Nobody sees the text, because Chrome does not draw the edges of letters the same each time.
const LOADING = '<title>Shop</title><body style="color: transparent">Loading';
const PAGES: Readonly<Record<string, readonly [string, string]>> = {
  "/": [
    "text/html",
    `${LOADING}<script>setTimeout(() => { ${CHANGE} }, 300)</script>`,
  ],
  "/never": ["text/html", LOADING],
  "/picture": ["image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
};

test.skipIf(!hasBrowser)(
  "capture-page waits for a text, replaces no file, and leaves no profile behind",
  async () => {
    const place = mkdtempSync(join(tmpdir(), "suco-see-"));
    // Without its folder, the first page fails, but not those after it.
    let temporary = join(place, "missing");
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const folder = yield* fs.makeTempDirectoryScoped({
            directory: place,
          });
          const capturePage = yield* CapturePage;
          const { url } = yield* serve((request) => {
            const { pathname } = new URL(request.url);
            const [type, body] = PAGES[pathname] ?? ["text/plain", ""];
            return new Response(body, { headers: { "content-type": type } });
          });
          const capture = (page: string, name: string, ready = {}) =>
            capturePage({
              url: `${url}${page}`,
              path: `${folder}/${name}`,
              width: 640,
              height: 480,
              ...ready,
            });
          const read = (name: string) =>
            fs
              .readFile(`${folder}/${name}`)
              .pipe(Effect.map((bytes) => Buffer.from(bytes)));
          const ready = { waitFor: '"3" apples' };

          const early = yield* Effect.flip(capture("/", "page.png", ready));
          expect(early._tag).toBe("PageNotCaptured");
          temporary = place;
          expect(yield* capture("/", "page.png", ready)).toEqual({
            path: `${folder}/page.png`,
            title: "Shop",
          });
          // Its profile is in a folder that goes away at the end.
          expect(yield* fs.readDirectory(place)).toContainEqual(
            expect.stringContaining("suco-browser-"),
          );
          const png = yield* read("page.png");
          expect(png.subarray(1, 4).toString()).toBe("PNG");
          expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
            640, 480,
          ]);
          yield* capture("/never", "new/never.png");
          const never = yield* read("new/never.png");
          expect(never.equals(png)).toBe(false);
          yield* capture("/picture", "picture.png");
          expect((yield* read("picture.png")).length).toBeGreaterThan(0);

          // One process, such as the MCP server, takes many, also at the same time.
          const all = [
            { name: "1.png", page: "/", wait: ready, picture: png },
            { name: "2.png", page: "/never", wait: {}, picture: never },
            { name: "3.png", page: "/", wait: ready, picture: png },
          ];
          yield* Effect.forEach(
            all,
            ({ page, name, wait }) => capture(page, name, wait),
            { concurrency: "unbounded" },
          );
          for (const { name, picture } of all) {
            expect((yield* read(name)).equals(picture)).toBe(true);
          }

          const again = yield* Effect.flip(capture("/never", "page.png"));
          expect(again._tag).toBe("FileExists");
          expect((yield* read("page.png")).equals(png)).toBe(true);
          const inFile = yield* Effect.flip(
            capture("/never", "page.png/a.png"),
          );
          expect(inFile._tag).toBe("PageNotCaptured");
          const nobody = capturePage({
            url: "http://127.0.0.1:9",
            path: `${folder}/nobody.png`,
          });
          expect((yield* Effect.flip(nobody))._tag).toBe("PageNotCaptured");
          expect(yield* fs.exists(`${folder}/nobody.png`)).toBe(false);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            CapturePageImplementation.layer.pipe(
              Layer.provide(RunLog.layerNoop),
              Layer.provideMerge(
                FileSystem.FileSystem.pipe(
                  Effect.map((real): FileSystem.FileSystem => ({
                    ...real,
                    makeTempDirectory: (options) =>
                      Effect.suspend(() =>
                        real.makeTempDirectory({
                          directory: temporary,
                          ...options,
                        }),
                      ),
                    makeTempDirectoryScoped: (options) =>
                      Effect.suspend(() =>
                        real.makeTempDirectoryScoped({
                          directory: temporary,
                          ...options,
                        }),
                      ),
                  })),
                  Layer.effect(FileSystem.FileSystem),
                  Layer.provideMerge(BunServices.layer),
                ),
              ),
            ),
          ),
        ),
      );
      const left = readdirSync(place).filter((name) => /suco|bun/u.test(name));
      expect(left).toEqual([]);
    } finally {
      rmSync(place, { recursive: true, force: true });
    }
  },
  60_000,
);
