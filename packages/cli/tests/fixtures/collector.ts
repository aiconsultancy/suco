import { fileURLToPath } from "node:url";
import { BunServices } from "@effect/platform-bun";
import {
  Clock,
  Config,
  Effect,
  FileSystem,
  Schema,
  type Scope,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));

const Attributes = Schema.Array(
  Schema.Struct({
    key: Schema.String,
    value: Schema.Record(Schema.String, Schema.Unknown),
  }),
);
const Span = Schema.Struct({
  name: Schema.String,
  traceId: Schema.String,
  spanId: Schema.String,
  parentSpanId: Schema.optionalKey(Schema.String),
  attributes: Attributes,
  events: Schema.Array(Schema.Unknown),
  status: Schema.Record(Schema.String, Schema.Unknown),
});
const Sent = Schema.fromJsonString(
  Schema.Struct({
    resourceSpans: Schema.Array(
      Schema.Struct({
        scopeSpans: Schema.Array(Schema.Struct({ spans: Schema.Array(Span) })),
      }),
    ),
  }),
);

interface Got {
  readonly path: string;
  readonly type: string | null;
  readonly body: string;
}

/** The spans that came with each request, in the order of the requests. */
export const spansIn = (got: ReadonlyArray<Got>) =>
  Effect.forEach(
    got.filter(({ path }) => path === "/v1/traces"),
    ({ body }) =>
      Schema.decodeEffect(Sent)(body).pipe(
        Effect.map(({ resourceSpans }) =>
          resourceSpans
            .flatMap(({ scopeSpans }) => scopeSpans)
            .flatMap(({ spans }) => spans),
        ),
      ),
  );

/** A collector that keeps what it gets, and answers after `delay` milliseconds. */
export const collector = (delay = 0) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const got: Array<Got> = [];
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: async (request) => {
          const body = await request.text();
          const type = request.headers.get("content-type");
          got.push({ path: new URL(request.url).pathname, type, body });
          await Bun.sleep(delay);
          return Response.json({});
        },
      });
      return { got, server, url: `http://127.0.0.1:${server.port ?? 0}` };
    }),
    ({ server }) => Effect.promise(() => server.stop(true)),
  );

/** Suco in a new folder, with these variables and no others. */
export const sucoFor = Effect.fnUntraced(function* (endpoint: string) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const folder = yield* fs.makeTempDirectoryScoped();
  const suco = Effect.fnUntraced(function* (
    { input = "", ...env }: Readonly<Record<string, string>>,
    ...args: ReadonlyArray<string>
  ) {
    const start = yield* Clock.currentTimeMillis;
    const { stdout, stderr } = yield* spawner.spawn(
      ChildProcess.make(MAIN, args, {
        cwd: folder,
        env: {
          PATH: yield* Config.String("PATH"),
          HOME: folder,
          SUCO_DATA: "memory",
          OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
          ...env,
        },
        // Suco reads the text on stdin until the end, and so does its MCP server.
        stdin: Stream.make(new TextEncoder().encode(input)),
      }),
    );
    const textOf = (stream: typeof stdout) =>
      stream.pipe(Stream.decodeText, Stream.mkString);
    const [output, problem] = yield* Effect.all(
      [textOf(stdout), textOf(stderr)],
      { concurrency: "unbounded" },
    );
    const milliseconds = (yield* Clock.currentTimeMillis) - start;
    return { output, problem, milliseconds };
  }, Effect.scoped);
  return { suco, folder };
});

export const run = <A, E>(
  work: Effect.Effect<A, E, BunServices.BunServices | Scope.Scope>,
) =>
  Effect.runPromise(
    work.pipe(Effect.scoped, Effect.provide(BunServices.layer)),
  );

export const TRACES = { OTEL_TRACES_EXPORTER: "otlp" };
export const AS_JSON = { ...TRACES, OTEL_EXPORTER_OTLP_PROTOCOL: "http/json" };
