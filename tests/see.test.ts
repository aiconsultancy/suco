// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { RunLog } from "suco/runs";
import { CapturePage } from "../.agents/abilities/capture-page/contract.ts";
import { CapturePageLive } from "../.agents/abilities/capture-page/live.ts";
import { ReadTraces } from "../.agents/abilities/read-traces/contract.ts";
import { ReadTracesLive } from "../.agents/abilities/read-traces/live.ts";

const layerWith = (env: Record<string, string>) =>
  Layer.mergeAll(CapturePageLive.layer, ReadTracesLive.layer).pipe(
    Layer.provide(RunLog.layerNoop),
    Layer.provide(BunServices.layer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );
const serve = (answer: (request: Request) => Response) => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
  return {
    url: `http://127.0.0.1:${server.port}`,
    [Symbol.asyncDispose]: () => server.stop(true),
  };
};

const span = (spanId: string, start: number, end: number, more: object) => ({
  traceId: "0123456789abcdef0123456789abcdef",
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
/** An answer of Aspire 17.0.1, with other spans. */
const ANSWER = {
  data: {
    resourceSpans: [
      {
        resource: {
          attributes: [
            stringOf("service.name", "shop"),
            { key: "service.instance.id", value: {} },
          ],
        },
        scopeSpans: [
          {
            spans: [
              span("late", 30, 40, { parentSpanId: "first" }),
              span("early", 10, 20, {
                parentSpanId: "first",
                status: { code: 2, message: "no stock" },
              }),
              span("deep", 11, 12, { parentSpanId: "early" }),
              span("first", 0, 50, {
                parentSpanId: "in-another-program",
                attributes: [stringOf("error.type", "OutOfStock")],
                status: { code: 2, message: "no stock" },
              }),
            ],
          },
        ],
      },
    ],
  },
  totalCount: 7,
};

test("read-traces gives a tree, and says what is wrong", async () => {
  const asked: Array<string> = [];
  await using dashboard = serve((request) => {
    const { pathname, search } = new URL(request.url);
    asked.push(pathname + search);
    if (request.headers.get("x-api-key") !== "right") {
      return new Response(null, { status: 401 });
    }
    return pathname.endsWith("0")
      ? new Response(null, { status: 404 })
      : Response.json(ANSWER);
  });
  const url = `${dashboard.url}/`;
  const read = (
    key: string,
    more: { readonly trace?: string; readonly onlyFailed?: boolean } = {},
  ) =>
    ReadTraces.pipe(
      Effect.flatMap((readTraces) => readTraces({ dashboard: url, ...more })),
      Effect.provide(layerWith({ ASPIRE_DASHBOARD_API_KEY: key })),
    );
  const { total, traces } = await Effect.runPromise(
    read("right", { onlyFailed: true }),
  );
  expect(total).toBe(7);
  const service = "shop";
  expect(traces).toEqual([
    {
      id: "0123456789abcdef0123456789abcdef",
      spans: [
        {
          name: "first",
          service,
          depth: 0,
          milliseconds: 50.5,
          error: "OutOfStock",
        },
        {
          name: "early",
          service,
          depth: 1,
          milliseconds: 10.5,
          error: "no stock",
        },
        { name: "deep", service, depth: 2, milliseconds: 1.5 },
        { name: "late", service, depth: 1, milliseconds: 10.5 },
      ],
    },
  ]);
  expect(asked).toEqual(["/api/telemetry/traces?limit=5&hasError=true"]);
  const none = "0".repeat(32);
  expect(await Effect.runPromise(read("right", { trace: none }))).toEqual({
    total: 0,
    traces: [],
  });
  expect(
    await read("wrong").pipe(Effect.flip, Effect.runPromise),
  ).toMatchObject({
    _tag: "TracesUnreadable",
    reason: expect.stringContaining("ASPIRE_DASHBOARD_API_KEY"),
  });
});

const hasBrowser = ["chromium", "google-chrome", "google-chrome-stable"].some(
  (name) => Bun.which(name) !== null,
);
test.skipIf(!hasBrowser)(
  "capture-page waits for a text, and replaces no file",
  async () => {
    const folder = await mkdtemp(join(tmpdir(), "suco-see-"));
    await using site = serve(
      () =>
        new Response(
          `<title>Shop</title><body>Loading<script>setTimeout(() => { document.body.innerText = 'It has "3" apples' }, 300)</script>`,
          { headers: { "content-type": "text/html" } },
        ),
    );
    const path = join(folder, "page.png");
    const capture = (
      url: string,
      file: string,
      more: { readonly waitFor?: string } = { waitFor: '"3" apples' },
    ) =>
      CapturePage.pipe(
        Effect.flatMap((capturePage) =>
          capturePage({
            url,
            path: file,
            ...more,
            width: 640,
            height: 480,
          }),
        ),
        Effect.provide(layerWith({})),
      );
    try {
      expect(await Effect.runPromise(capture(site.url, path))).toEqual({
        path,
        title: "Shop",
      });
      const png = readFileSync(path);
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([640, 480]);
      const early = join(folder, "early.png");
      await Effect.runPromise(capture(site.url, early, {}));
      expect(readFileSync(early).equals(png)).toBe(false);

      // One process, such as the MCP server, takes many, also at the same time.
      const files = ["1.png", "2.png", "3.png"].map((name) =>
        join(folder, name),
      );
      await Effect.runPromise(
        Effect.forEach(files, (file) => capture(site.url, file), {
          concurrency: "unbounded",
        }),
      );
      expect(files.filter((file) => readFileSync(file).equals(png))).toEqual(
        files,
      );
      const again = await capture(site.url, path).pipe(
        Effect.flip,
        Effect.runPromise,
      );
      expect(again).toMatchObject({ _tag: "FileExists", path });
      expect(readFileSync(path).equals(png)).toBe(true);
      const other = join(folder, "other.png");
      const nobody = "http://127.0.0.1:9";
      const failed = await capture(nobody, other).pipe(
        Effect.flip,
        Effect.runPromise,
      );
      expect(failed).toMatchObject({ _tag: "PageNotCaptured", url: nobody });
      expect(existsSync(other)).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
  60_000,
);
