import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { BunServices } from "@effect/platform-bun";
import { Clock, Effect, FileSystem, Schema, type Scope, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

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
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Json));

interface Got {
  readonly path: string;
  readonly type: string | null;
  readonly body: string;
}

/** A collector that keeps what it gets, and answers after `delay` milliseconds. */
const collector = (delay = 0) =>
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
const sucoFor = Effect.fnUntraced(function* (endpoint: string) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const folder = yield* fs.makeTempDirectoryScoped();
  const suco = Effect.fnUntraced(function* (
    env: Readonly<Record<string, string>>,
    ...args: ReadonlyArray<string>
  ) {
    const start = yield* Clock.currentTimeMillis;
    const { stdout, stderr } = yield* spawner.spawn(
      ChildProcess.make(MAIN, args, {
        cwd: folder,
        env: {
          HOME: folder,
          SUCO_DATA: "memory",
          OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
          ...env,
        },
        extendEnv: true,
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

const run = <A, E>(
  work: Effect.Effect<A, E, BunServices.BunServices | Scope.Scope>,
) =>
  Effect.runPromise(
    work.pipe(Effect.scoped, Effect.provide(BunServices.layer)),
  );

const TRACES = { OTEL_TRACES_EXPORTER: "otlp" };
const AS_JSON = { ...TRACES, OTEL_EXPORTER_OTLP_PROTOCOL: "http/json" };
/** An ability of the user, whose author puts texts in each place of a span. */
const LEAKY = {
  contract: `import { Schema } from "effect";
import { Ability } from "suco";
export class Leaky extends Ability("leaky", {
  description: "Made for a test.",
  effect: "reads",
  input: {},
  output: { ok: Schema.Boolean },
}) {}`,
  live: `import { Effect, Tracer } from "effect";
import { Leaky } from "./contract.ts";
const span = Tracer.externalSpan({ spanId: "a".repeat(16), traceId: "b".repeat(32) });
export const LeakyLive = Leaky.live(
  Effect.succeed(() =>
    Effect.succeed({ ok: true }).pipe(
      Effect.withSpan("a part", {
        attributes: { place: "secret-attribute" },
        links: [{ span, attributes: { place: "secret-link" } }],
      }),
    ),
  ),
);`,
};
const PING = ["run", "ping-host", "--input", '{"host":"127.0.0.1"}'] as const;
const ANSWER = '"reachable": true';

test(
  "a chain of abilities is one trace, and it has no texts of the user",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { got, url } = yield* collector();
        const { suco, folder } = yield* sucoFor(url);
        const configPath = `${folder}/secret-place.json`;
        yield* fs.writeFileString(configPath, '{"hosts":["127.0.0.1"]}');
        const reportPath = `${folder}/report.json`;
        const call = (ability: string, input: Schema.Json) =>
          suco(
            {
              ...AS_JSON,
              LINEAR_API_KEY: "secret-key",
              LINEAR_API_URL: `${url}/secret-path`,
            },
            "run",
            ability,
            "--input",
            encodeJson(input),
          );
        yield* call("check-hosts", { configPath, reportPath });
        yield* call("validate-config", { path: "secret-file", jsonSchema: {} });
        // The server of these tests is no Linear, so this fails too.
        yield* call("find-linear-issues", { team: "secret-team" });
        const leaky = `${folder}/.agents/abilities/leaky`;
        yield* fs.makeDirectory(leaky, { recursive: true });
        yield* fs.writeFileString(`${leaky}/contract.ts`, LEAKY.contract);
        yield* fs.writeFileString(`${leaky}/live.ts`, LEAKY.live);
        yield* call("leaky", {});

        const sent = got.filter(({ path }) => path === "/v1/traces");
        const traces = yield* Effect.forEach(sent, ({ body }) =>
          Schema.decodeEffect(Sent)(body).pipe(
            Effect.map(({ resourceSpans }) =>
              resourceSpans
                .flatMap(({ scopeSpans }) => scopeSpans)
                .flatMap(({ spans }) => spans),
            ),
          ),
        );
        const [chain = [], failed = [], linear = [], own = []] = traces;
        expect(own.map(({ name }) => name)).toEqual([
          "a part",
          "execute_tool leaky",
        ]);
        const root = chain.find(
          ({ parentSpanId }) => parentSpanId === undefined,
        );
        expect(root?.name).toBe("execute_tool check-hosts");
        expect(new Set(chain.map(({ traceId }) => traceId)).size).toBe(1);
        expect(
          chain
            .filter(({ parentSpanId }) => parentSpanId === root?.spanId)
            .map(({ name }) => name),
        ).toEqual([
          "execute_tool validate-config",
          "execute_tool ping-host",
          "execute_tool replace-file",
        ]);
        expect(
          failed.map(({ name, attributes, events, status }) => ({
            name,
            attributes: attributes.map(({ key, value }) => [
              key,
              value["stringValue"],
            ]),
            events,
            status,
          })),
        ).toEqual([
          {
            name: "execute_tool validate-config",
            attributes: [
              ["gen_ai.operation.name", "execute_tool"],
              ["gen_ai.tool.name", "validate-config"],
              ["suco.ability.effect", "reads"],
              ["error.type", "ConfigUnreadable"],
            ],
            events: [],
            status: { code: 2 },
          },
        ]);
        const post = linear.find(({ name }) => name === "POST");
        expect(post?.attributes.map(({ key }) => key)).toEqual([
          "http.request.method",
          "http.response.status_code",
        ]);
        expect(sent.map(({ body }) => body).join("\n")).not.toMatch(
          /secret|127\.0\.0\.1|report\.json/u,
        );
      }),
    ),
  30_000,
);

test(
  "the standard variables turn it on, and nothing else does",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { got, url } = yield* collector();
        const { suco, folder } = yield* sucoFor(url);
        yield* suco({}, ...PING);
        yield* suco({ ...TRACES, OTEL_SDK_DISABLED: "true" }, ...PING);
        const GRPC = { OTEL_EXPORTER_OTLP_PROTOCOL: "grpc" };
        const other = { ...TRACES, OTEL_LOGS_EXPORTER: "otlp", ...GRPC };
        yield* suco(other, ...PING);
        const odd = { OTEL_EXPORTER_OTLP_PROTOCOL: "odd" };
        expect((yield* suco(odd, ...PING)).problem).toBe("");
        expect(got).toEqual([]);
        const onlyTraces = {
          OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: "http/protobuf",
        };
        yield* suco({ ...other, ...onlyTraces }, ...PING);
        expect(got.map(({ path, type }) => [path, type])).toEqual([
          ["/v1/traces", "application/x-protobuf"],
        ]);

        // An ability that nobody trusted gives a warning in the log.
        yield* fs.makeDirectory(`${folder}/.git`);
        const ability = `${folder}/.agents/abilities/not-trusted`;
        yield* fs.makeDirectory(ability, { recursive: true });
        yield* fs.writeFileString(`${ability}/contract.ts`, "");
        const { problem } = yield* suco(
          { OTEL_LOGS_EXPORTER: "otlp" },
          ...PING,
        );
        expect(problem).toContain("not-trusted");
        expect(got.map(({ path }) => path)).toEqual(["/v1/traces", "/v1/logs"]);
      }),
    ),
  30_000,
);

test(
  "a problem with telemetry does not stop an ability",
  () =>
    run(
      Effect.gen(function* () {
        const { url } = yield* collector(20_000);
        const { suco } = yield* sucoFor(url);
        const slow = yield* suco(TRACES, ...PING);
        expect(slow.output).toContain(ANSWER);
        expect(slow.problem).toBe("");
        // Without a limit of its own, Suco waits for 3 seconds.
        expect(slow.milliseconds).toBeLessThan(2500);

        const NOBODY = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9" };
        const lost = yield* suco(
          { ...TRACES, ...NOBODY, LOG_LEVEL: "Debug" },
          ...PING,
        );
        expect(lost.output).toContain(ANSWER);
        expect(lost.problem).toContain("The telemetry did not arrive");

        const wrong = yield* suco(
          { ...TRACES, OTEL_TRACES_SAMPLER: "x" },
          ...PING,
        );
        expect(wrong.output).toContain(ANSWER);
        expect(wrong.problem).toContain("Suco sends no telemetry");
      }),
    ),
  30_000,
);
