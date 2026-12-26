import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { ConfigProvider, Effect, FileSystem, Schema } from "effect";
import { Digest } from "effect/crypto";
import { TestClock } from "effect/testing";
import { type Call, makeCalledBy } from "../src/call.ts";
import {
  AS_JSON,
  collector,
  run,
  spansIn,
  sucoFor,
} from "./fixtures/collector.ts";

const Json = Schema.fromJsonString(Schema.Json);
const encodeJson = Schema.encodeSync(Json);
const decodeJson = Schema.decodeEffect(Json);
const HOST = { host: "127.0.0.1" };
const PING = ["run", "ping-host", "--input", encodeJson(HOST)] as const;

/** Suco with a collector, and what the last run said about its caller. */
const tracedSuco = Effect.gen(function* () {
  const { got, url } = yield* collector();
  const { suco, folder } = yield* sucoFor(url);
  const callerOf = Effect.fnUntraced(function* (
    env: Readonly<Record<string, string>>,
    ...args: ReadonlyArray<string>
  ) {
    const before = got.length;
    const { output, problem } = yield* suco({ ...AS_JSON, ...env }, ...args);
    expect([problem, got.length]).toEqual(["", before + 1]);
    const spans = (yield* spansIn(got)).at(-1) ?? [];
    const span = spans.find(({ name }) => name === "execute_tool ping-host");
    const valueOf = (name: string) =>
      span?.attributes.find(({ key }) => key === name)?.value["stringValue"];
    return {
      output,
      session: valueOf("session.id"),
      trace: valueOf("suco.trace"),
      id: span?.traceId,
      parent: span?.parentSpanId,
    };
  });
  return { suco, folder, callerOf };
});

test(
  "calls with the same name are in one trace, in one session or one project",
  () =>
    run(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { callerOf, folder } = yield* tracedSuco;
        const a = { SUCO_SESSION: "a" };
        const first = yield* callerOf(a, ...PING, "--trace", "release");
        expect(first).toMatchObject({ session: "a", trace: "release" });
        expect(first.output).toContain('"reachable": true');

        // The flags, the field, the environment and `code` say the same.
        const same = { ...first, output: expect.any(String) };
        const field = { ...HOST, _suco: { session: "a", trace: "release" } };
        expect(
          yield* Effect.all([
            callerOf({}, "run", "ping-host", "--input", encodeJson(field)),
            // A flag comes before the field.
            callerOf(
              {},
              "run",
              "ping-host",
              "--input",
              encodeJson({ ...field, _suco: { session: "a", trace: "old" } }),
              "--trace",
              "release",
            ),
            callerOf({ ...a, SUCO_TRACE: "release" }, ...PING),
            callerOf(
              { SUCO_SESSION: "other" },
              "code",
              'return await tools["ping-host"]({ host: "127.0.0.1" })',
              "--session",
              "a",
              "--trace",
              "release",
            ),
          ]),
        ).toEqual([
          same,
          same,
          same,
          // The span of the program is between.
          { ...same, parent: expect.any(String) },
        ]);

        const others = yield* Effect.all([
          callerOf({ SUCO_SESSION: "b" }, ...PING, "--trace", "release"),
          callerOf(a, ...PING, "--trace", "other"),
          callerOf({}, ...PING, "--trace", "release"),
          callerOf(a, ...PING),
        ]);
        expect(new Set([first, ...others].map(({ id }) => id)).size).toBe(5);
        const [, , noSession, noName] = others;
        expect(noSession.session).toBeUndefined();
        expect([noName.trace, noName.parent]).toEqual([undefined, undefined]);

        // Without a session, the folder of the project counts.
        yield* fs.makeDirectory(`${folder}/.git`);
        const elsewhere = yield* callerOf({}, ...PING, "--trace", "release");
        expect(elsewhere.id).not.toBe(noSession.id);
      }),
    ),
  60_000,
);

test(
  "the environment has the session of the agent and the trace of the shell",
  () =>
    run(
      Effect.gen(function* () {
        const { suco, callerOf } = yield* tracedSuco;
        const id = "4bf92f3577b34da6a3ce929d0e0e4736";
        const span = "00f067aa0ba902b7";
        const shell = { TRACEPARENT: `00-${id}-${span}-01` };
        expect(
          yield* callerOf({ ...shell, CLAUDE_CODE_SESSION_ID: "c" }, ...PING),
        ).toMatchObject({ session: "c", id, parent: span });
        expect((yield* callerOf(shell, ...PING, "--trace", "x")).id).not.toBe(
          id,
        );
        // A variable that nobody can use is as none.
        const long = "x".repeat(201);
        const odd = { SUCO_SESSION: long, SUCO_TRACE: long, TRACEPARENT: "x" };
        expect(
          yield* callerOf({ ...odd, CODEX_THREAD_ID: "d" }, ...PING),
        ).toMatchObject({ session: "d", trace: undefined, parent: undefined });

        for (const wrong of [{ sesion: "a" }, { trace: "" }, "release"]) {
          const input = encodeJson({ ...HOST, _suco: wrong });
          const { output, problem } = yield* suco(
            {},
            "run",
            "ping-host",
            "--input",
            input,
          );
          expect(output).toBe("");
          expect(problem).toContain("InvalidAbilityInput");
        }
      }),
    ),
  60_000,
);

test(
  "the MCP server takes the session that the harness sends, and the field first",
  () =>
    run(
      Effect.gen(function* () {
        const { callerOf } = yield* tracedSuco;
        const start = {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        };
        const callOf = (params: Schema.JsonObject) =>
          [
            { id: 1, method: "initialize", params: start },
            { method: "notifications/initialized" },
            { id: 2, method: "tools/call", params },
          ]
            .map((message) => encodeJson({ jsonrpc: "2.0", ...message }))
            .join("\n");
        const ask = (_meta: Schema.JsonObject, _suco: Schema.JsonObject) =>
          callerOf(
            {
              // The server lives longer than what started it.
              TRACEPARENT: `00-${"1".repeat(32)}-${"2".repeat(16)}-01`,
              SUCO_TRACE: "old",
              input: `${callOf({
                name: "ping-host",
                arguments: { ...HOST, _suco },
                _meta,
              })}\n`,
            },
            "mcp",
          );
        const id = "4bf92f3577b34da6a3ce929d0e0e4736";
        const traceparent = `00-${id}-00f067aa0ba902b7-01`;
        expect((yield* ask({ traceparent }, {})).id).toBe(id);
        const ofOpenCode = { "ai.opencode/sessionID": "open" };
        expect(yield* ask(ofOpenCode, {})).toMatchObject({ session: "open" });
        expect(yield* ask({ threadId: "codex" }, {})).toMatchObject({
          session: "codex",
        });
        expect(
          yield* ask(ofOpenCode, { session: "own", trace: "release" }),
        ).toMatchObject({ session: "own", trace: "release" });
      }),
    ),
  60_000,
);

test("without a session, a name is good for one day", () =>
  Effect.gen(function* () {
    const calledBy = yield* makeCalledBy;
    const idOf = (call: Call) =>
      Effect.currentParentSpan.pipe(
        calledBy(call),
        Effect.map(({ traceId }) => traceId),
      );
    const names = [{ trace: "release" }, { session: "a", trace: "release" }];
    const before = yield* Effect.forEach(names, idOf);
    yield* TestClock.adjust("1 hour");
    expect(yield* Effect.forEach(names, idOf)).toEqual(before);
    // No two pairs are the same text.
    expect(yield* idOf({ session: "a\nb", trace: "c" })).not.toBe(
      yield* idOf({ session: "a", trace: "b\nc" }),
    );
    yield* TestClock.adjust("23 hours");
    const [tomorrow, later] = yield* Effect.forEach(names, idOf);
    expect(tomorrow).not.toBe(before[0]);
    expect(later).toBe(before[1]);
  }).pipe(
    Effect.provide([
      BunServices.layer,
      Digest.layerWebCrypto,
      TestClock.layer(),
      ConfigProvider.layer(ConfigProvider.fromUnknown({})),
    ]),
    Effect.runPromise,
  ));

test(
  "the history shows the runs of a name, from different processes",
  () =>
    run(
      Effect.gen(function* () {
        const { suco, folder } = yield* sucoFor("http://127.0.0.1:9");
        const kept = { SUCO_DATA: `${folder}/data` };
        yield* suco({ ...kept, SUCO_SESSION: "a" }, ...PING, "--trace", "x");
        yield* suco({ ...kept, SUCO_SESSION: "b" }, ...PING, "--trace", "x");
        yield* suco({ ...kept, SUCO_SESSION: "b" }, ...PING);
        const query = encodeJson({ trace: "x" });
        const args = ["run", "inspect-runs", "--input", query] as const;
        const { output } = yield* suco(kept, ...args);
        expect(yield* decodeJson(output)).toMatchObject({
          runs: ["a", "b"].map((session) => ({
            session,
            trace: "x",
            steps: [{ ability: "ping-host", status: "succeeded" }],
          })),
        });
      }),
    ),
  30_000,
);
