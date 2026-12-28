import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Fiber, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { Ability } from "suco";
import { Catalogue } from "suco/catalogue";
import { RunLog } from "suco/runs";
import { Server } from "../../../tests/e2e/program.ts";
import { here } from "../../../tests/fixtures/run.ts";
import {
  contract,
  implementation,
} from "../../library/tests/fixtures/own-abilities.ts";
import { makeCode } from "../src/code.ts";

class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  id: Schema.String,
}) {}

class FindItem extends Ability("find-item", {
  description: "Made for a test.",
  effect: "reads",
  input: { id: Schema.String },
  output: { found: Schema.String },
  errors: [NotFound],
}) {}

class RemoveItem extends Ability("remove-item", {
  description: "Made for a test.",
  effect: "destroys",
  input: {},
  output: {},
}) {}

class ReplaceItem extends Ability("replace-item", {
  description: "Made for a test.",
  effect: "reads",
  input: {},
  output: {},
  uses: [RemoveItem],
}) {}

const layer = Catalogue.layer([
  FindItem.implement(
    Effect.succeed(({ id }) =>
      id === "absent"
        ? NotFound.make({ id })
        : // Longer than a program can work without an ability.
          TestClock.adjust("10 minutes").pipe(Effect.as({ found: id })),
    ),
  ),
  RemoveItem.implement(Effect.succeed(() => Effect.die("It ran"))),
  ReplaceItem.implement(Effect.as(RemoveItem, () => Effect.die("It ran"))),
]).pipe(
  Layer.provideMerge(RunLog.layerNoop),
  Layer.provideMerge(TestClock.layer()),
);

const runCode = (program: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const run = yield* makeCode;
      return yield* run(program).pipe(
        Effect.catchTag("CodeFailed", (failed) => Effect.succeed(failed)),
      );
    }).pipe(Effect.provide(layer)),
  );

const DEEP = "let deep = {}; for (let i = 0; i < 110; i++) deep = { deep };";

test.each([
  ['return await tools["find-item"]({ id: "a" })', { found: "a" }],
  [
    `const find = async (id) => {
      try { return (await tools["find-item"]({ id })).found; }
      catch (e) { return [e._tag, e.id]; }
    };
    return await Promise.all(["a", "absent"].map(find))`,
    ["a", ["NotFound", "absent"]],
  ],
  [
    'try { await tools["find-item"]({ id: 5 }) } catch (e) { return [e._tag, e.ability] }',
    ["InvalidAbilityInput", "find-item"],
  ],
  ["return Object.keys(tools)", ["find-item", "remove-item", "replace-item"]],
  ['return search("find item").map((a) => a.input.type)', ["object"]],
  [
    'return search("")[0]',
    { name: "find-item", description: "Made for a test.", effect: "reads" },
  ],
  [
    "return [typeof process, typeof Bun, typeof fetch, typeof globalThis, typeof setTimeout]",
    Array(5).fill("undefined"),
  ],
])("a program gives its value: %s", async (program, value) => {
  expect(await runCode(program)).toEqual({ value });
});

test.each([
  [
    'await tools["find-item"]({ id: "absent" })',
    "ExecutionFailure",
    "NotFound",
  ],
  ['await tools["find-itm"]({})', "AbilityNotFound", "find-itm"],
  ['await tools["remove-item"]({})', "DestructiveAbility", "own tool"],
  ['await tools["replace-item"]({})', "DestructiveAbility", "own tool"],
  ["search(5)", "InvalidQuery", "words"],
  ['import x from "node:fs"', "ExecutionFailure", "Cannot import"],
  ['await import("node:fs")', "ExecutionFailure", "Cannot import"],
  ['require("node:fs")', "ExecutionFailure", "Cannot import"],
  ['new Function("return 1")', "ExecutionFailure", "not supported"],
  ["const x = ;", "ParseError", "Unexpected"],
])("a program fails at its line: %s", async (program, kind, message) => {
  expect(await runCode(`\n${program}`)).toMatchObject({
    kind,
    message: expect.stringContaining(message),
    line: 2,
  });
});

test.each([
  ['return "x".repeat(1000001)', "OutputLimit", "1000000 bytes"],
  ['console.log("x".repeat(1000001))', "OutputLimit", "1000000 bytes"],
  [`${DEEP} return deep`, "ExecutionFailure", "depth"],
  [
    `${DEEP} await tools["find-item"]({ id: deep })`,
    "ExecutionFailure",
    "depth",
  ],
])("a value has a limit: %s", async (program, kind, message) => {
  expect(await runCode(program)).toMatchObject({
    kind,
    message: expect.stringContaining(message),
  });
});

test("sleep waits in seconds without using the program's own time", () =>
  Effect.gen(function* () {
    const run = yield* makeCode;
    for (const value of ["0", '"5"', "1e100"]) {
      expect(yield* Effect.flip(run(`await sleep(${value})`))).toMatchObject({
        kind: "InvalidSleep",
        message: expect.stringContaining("from 1 to 3600 seconds"),
      });
    }
    const fiber = yield* run("await sleep(7); return true").pipe(
      Effect.forkChild,
    );
    yield* TestClock.adjust("6 seconds");
    expect(fiber.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("1 second");
    expect(yield* Fiber.join(fiber)).toEqual({ value: true });
  }).pipe(Effect.provide(layer), Effect.runPromise));

const fixture = () => {
  const home = mkdtempSync(join(tmpdir(), "suco-code-"));
  const env = {
    PATH: process.env["PATH"] ?? "",
    HOME: home,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_STATE_HOME: join(home, "state"),
    SUCO_DATA: home,
    CODE_TOKEN: "not-a-real-secret",
  };
  const options = { cwd: home, env };
  return {
    home,
    options,
    write: (name: string, files: Record<string, string>) =>
      Promise.all(
        Object.entries(files).map(([file, text]) =>
          Bun.write(join(home, ".agents/abilities", name, file), text),
        ),
      ),
    run: (program: string, stdin = "") => {
      const { exitCode, stdout, stderr } = Bun.spawnSync(
        ["bun", join(import.meta.dir, "../src/main.ts"), "code", program],
        { ...options, stdin: new TextEncoder().encode(stdin), timeout: 15_000 },
      );
      return { exitCode, stdout: String(stdout), stderr: String(stderr) };
    },
    [Symbol.dispose]: () => {
      rmSync(home, { recursive: true, force: true });
    },
  };
};

test("suco code stops an endless loop", async () => {
  using app = fixture();
  const { exitCode, stdout, stderr } = await here(
    [
      "code",
      'await tools["inspect-runs"]({ ability: "code" }); while (true) {}',
    ],
    { folder: app.home, env: { SUCO_DATA: "memory" }, speed: 100 },
  );
  expect({ exitCode, stdout }).toEqual({ exitCode: 1, stdout: "" });
  expect(JSON.parse(stderr)).toMatchObject({ kind: "TimeoutExceeded" });
}, 20_000);

test("suco code reads the program from stdin in a separate process", () => {
  using app = fixture();
  const { exitCode, stdout, stderr } = app.run("-", "return 1");
  expect({ exitCode, stderr, value: JSON.parse(stdout) }).toEqual({
    exitCode: 0,
    stderr: "",
    value: { value: 1 },
  });
});

test("MCP runs calls in one history tree and reports program errors", async () => {
  using app = fixture();
  const server = new Server("code", app.home, app.options);
  try {
    expect(
      await server.call("code", {
        program: `
      const answers = await Promise.all(["one","two"].map(ability => tools["inspect-runs"]({ability})));
      console.log(answers.length);
      return answers.map(a => a.runs.length);
    `,
      }),
    ).toEqual({ ok: { value: [0, 0], logs: ["2"] } });
    expect(
      await server.call("inspect-runs", { ability: "code" }),
    ).toMatchObject({
      ok: {
        runs: [
          {
            steps: [
              { ability: "code", status: "succeeded", parentId: null },
              {
                ability: "inspect-runs",
                status: "succeeded",
                parentId: expect.any(String),
              },
              {
                ability: "inspect-runs",
                status: "succeeded",
                parentId: expect.any(String),
              },
            ],
          },
        ],
      },
    });
    expect(await server.call("code", { program: "return missing" })).toEqual({
      error: { _tag: "CodeFailed" },
    });
  } finally {
    expect(await server.stop("close")).toEqual({ ok: null });
  }
}, 15_000);

test("calls run at the same time, and a program never sees a secret", async () => {
  using app = fixture();
  await app.write("echo", {
    "contract.ts": contract(
      "Echo",
      "echo",
      'secrets: { CODE_TOKEN: "test" }, errors: [SecretMissing, Refused],',
      `import { SecretMissing } from "suco";
      export class Refused extends Schema.TaggedError()("Refused", { reason: Schema.String }) {}`,
    ),
    "run.ts": implementation(
      "Echo",
      `Effect.gen(function* () {
        const second = yield* Deferred.make();
        return Effect.fn(function* ({ subject }, { secrets }) {
          const token = Redacted.value(yield* secrets.CODE_TOKEN);
          if (subject === "first") {
            yield* Deferred.await(second);
            return { result: token };
          }
          yield* Deferred.succeed(second, undefined);
          return yield* Refused.make({ reason: token });
        });
      })`,
      'import { Deferred, Redacted } from "effect"; import { Refused } from "./contract.ts";',
    ),
  });
  const { stdout } = await here(
    [
      "code",
      `
    const [first, second] = await Promise.allSettled(
      ["first", "second"].map((subject) => tools["echo"]({ subject })),
    );
    console.log(first.value.result);
    return [first.value.result, second.reason.reason];
  `,
    ],
    {
      folder: app.home,
      env: { SUCO_DATA: "memory", CODE_TOKEN: "not-a-real-secret" },
    },
  );
  expect(JSON.parse(stdout)).toEqual({
    value: ["<redacted>", "<redacted>"],
    logs: ["<redacted>"],
  });
}, 10_000);

test("a program that ends stops the process of an ability that still runs", async () => {
  using app = fixture();
  await app.write("slow", {
    "contract.ts": contract("Slow", "slow"),
    "run.ts": implementation(
      "Slow",
      `Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const started = yield* Deferred.make();
        return ({ subject }) =>
          subject === "pid"
            ? Deferred.await(started)
            : Effect.scoped(
                Effect.gen(function* () {
                  const child = yield* spawner.spawn(ChildProcess.make("sleep", ["20"]));
                  yield* Deferred.succeed(started, { result: String(child.pid) });
                  return { result: String(yield* child.exitCode) };
                }),
              );
      })`,
      'import { Deferred } from "effect"; import { ChildProcess, ChildProcessSpawner } from "effect/process";',
    ),
  });
  const { stdout } = app.run(`
    tools["slow"]({ subject: "start" });
    return Number((await tools["slow"]({ subject: "pid" })).result);
  `);
  const { value } = JSON.parse(stdout);
  expect(value).toBeGreaterThan(1);
  expect(() => process.kill(value, 0)).toThrow(/ESRCH/u);
}, 20_000);
