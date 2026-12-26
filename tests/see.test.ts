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
  const port = server.port ?? 0;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    [Symbol.asyncDispose]: () => server.stop(true),
  };
};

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
const answerWith = (spans: ReadonlyArray<object>) => ({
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

test("read-traces gives a tree, and its key to nobody else", async () => {
  const asked: Array<string> = [];
  const stolen: Array<string> = [];
  await using other = serve(({ headers }) => {
    stolen.push(...headers.keys());
    return Response.json(answerWith(SPANS));
  });
  const answers: Readonly<Record<string, () => Response>> = {
    "": () => Response.json(answerWith(SPANS)),
    "/none": () => new Response(null, { status: 404 }),
    "/moved": () => Response.redirect(other.url),
    "/broken": () => Response.json({ title: "a bug" }, { status: 500 }),
    "/many": () =>
      Response.json(
        answerWith(
          Array.from({ length: 250 }, (_, i) => span(`${i}`, i, i, {})),
        ),
      ),
  };
  const nameOf: Readonly<Record<string, string>> = {
    [`/${"3".repeat(32)}`]: "/broken",
    [`/${"0".repeat(32)}`]: "/none",
    [`/${"1".repeat(32)}`]: "/moved",
    [`/${"2".repeat(32)}`]: "/many",
  };
  await using dashboard = serve(({ url, headers }) => {
    const { pathname, search } = new URL(url);
    const path = pathname.replace("/api/telemetry/traces", "");
    asked.push(pathname + search);
    return headers.get("x-api-key") === "right"
      ? (answers[nameOf[path] ?? path]?.() ?? new Response())
      : new Response(null, { status: 401 });
  });
  const { port } = dashboard;
  const read = (
    key: string,
    more: { readonly trace?: string; readonly onlyFailed?: boolean } = {},
  ) =>
    ReadTraces.pipe(
      Effect.flatMap((readTraces) => readTraces({ port, ...more })),
      Effect.provide(layerWith({ ASPIRE_DASHBOARD_API_KEY: key })),
    );

  const found = await Effect.runPromise(read("right", { onlyFailed: true }));
  expect(asked).toEqual(["/api/telemetry/traces?limit=5&hasError=true"]);
  const service = "shop";
  expect(found).toEqual({
    total: 7,
    traces: [
      {
        id: ID,
        spanCount: 6,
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
          // These two say that each is above the other.
          {
            name: "hen",
            service,
            depth: 0,
            milliseconds: 1.5,
            error: "failed",
          },
          { name: "egg", service, depth: 1, milliseconds: 1.5 },
        ],
      },
    ],
  });

  const many = await Effect.runPromise(
    read("right", { trace: "2".repeat(32) }),
  );
  expect(
    many.traces.map(({ spanCount, spans }) => [spanCount, spans.length]),
  ).toEqual([[250, 200]]);
  expect(
    await Effect.runPromise(read("right", { trace: "0".repeat(32) })),
  ).toEqual({ total: 0, traces: [] });
  for (const wrong of ["1", "3"]) {
    const failing = read("right", { trace: wrong.repeat(32) });
    expect(await failing.pipe(Effect.flip, Effect.runPromise)).toMatchObject({
      _tag: "TracesUnreadable",
    });
  }
  expect(stolen).toEqual([]);
  await using shop = serve(() => new Response("Not here", { status: 404 }));
  const noDashboard = ReadTraces.pipe(
    Effect.flatMap((readTraces) => readTraces({ port: shop.port })),
    Effect.provide(layerWith({})),
  );
  expect(await noDashboard.pipe(Effect.flip, Effect.runPromise)).toMatchObject({
    reason: "There is no Aspire dashboard on this port",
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
const CHANGE = `document.body.innerText = 'It has "3" apples'`;
const PAGES: Readonly<Record<string, readonly [string, string]>> = {
  "/": [
    "text/html",
    `<title>Shop</title><body>Loading<script>setTimeout(() => { ${CHANGE} }, 300)</script>`,
  ],
  "/never": ["text/html", "<title>Shop</title><body>Loading"],
  "/picture": ["image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
};
test.skipIf(!hasBrowser)(
  "capture-page waits for a text, and replaces no file",
  async () => {
    const folder = await mkdtemp(join(tmpdir(), "suco-see-"));
    await using site = serve(({ url }) => {
      const [type, body] = PAGES[new URL(url).pathname] ?? ["text/plain", ""];
      return new Response(body, { headers: { "content-type": type } });
    });
    const capture = (page: string, name: string, waitFor?: string) =>
      CapturePage.pipe(
        Effect.flatMap((capturePage) =>
          capturePage({
            url: `${site.url}${page}`,
            path: join(folder, name),
            width: 640,
            height: 480,
            ...(waitFor !== undefined && { waitFor }),
          }),
        ),
        Effect.provide(layerWith({})),
      );
    const apples = '"3" apples';
    const read = (name: string) => readFileSync(join(folder, name));
    try {
      expect(await Effect.runPromise(capture("/", "page.png", apples))).toEqual(
        { path: join(folder, "page.png"), title: "Shop" },
      );
      const png = read("page.png");
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([640, 480]);
      await Effect.runPromise(capture("/never", "new/never.png"));
      expect(read("new/never.png").equals(png)).toBe(false);
      await Effect.runPromise(capture("/picture", "picture.png"));
      expect(read("picture.png").subarray(1, 4).toString()).toBe("PNG");

      // One process, such as the MCP server, takes many, also at the same time.
      const names = ["1.png", "2.png", "3.png"];
      await Effect.runPromise(
        Effect.forEach(names, (name) => capture("/", name, apples), {
          concurrency: "unbounded",
        }),
      );
      expect(names.filter((name) => read(name).equals(png))).toEqual(names);

      const again = capture("/never", "page.png");
      expect(await again.pipe(Effect.flip, Effect.runPromise)).toMatchObject({
        _tag: "FileExists",
      });
      expect(read("page.png").equals(png)).toBe(true);
      await site[Symbol.asyncDispose]();
      const nobody = capture("/", "nobody.png");
      expect(await nobody.pipe(Effect.flip, Effect.runPromise)).toMatchObject({
        _tag: "PageNotCaptured",
      });
      expect(existsSync(join(folder, "nobody.png"))).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
  60_000,
);
