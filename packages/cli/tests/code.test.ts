import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server } from "../../../tests/e2e/program.ts";
import { contract, live } from "../../library/tests/fixtures/own-abilities.ts";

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
    run: (program: string, stdin?: string) => {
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

test("stdin: search gives contracts or summaries, and console stays in JSON", () => {
  using app = fixture();
  const out = app.run(
    "-",
    `
    console.log(Object.keys(tools).includes("ping-host"));
    return [search("ping-host")[0],search("").find(a => a.name === "ping-host")];
  `,
  );
  expect(out).toMatchObject({ exitCode: 0, stderr: "" });
  const { value, logs } = JSON.parse(out.stdout);
  expect(logs).toEqual(["true"]);
  expect(value[0]).toMatchObject({
    name: "ping-host",
    import: "suco/hosts",
    input: { type: "object" },
    output: { type: "object" },
    errors: [expect.any(Object)],
    uses: [],
  });
  expect(value[1]).toEqual({
    name: "ping-host",
    description: value[0].description,
    effect: "reads",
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

const missing = 'await tools["validate-config"]({path:"absent",jsonSchema:{}})';

test.each([
  [missing, "ExecutionFailure", "ConfigUnreadable"],
  [
    'await tools["ping-host"]({host:5})',
    "ExecutionFailure",
    "InvalidAbilityInput",
  ],
  ['await tools["ping-hst"]({})', "AbilityNotFound", "ping-host"],
  ['await tools["write-file"]({})', "DestructiveAbility", "as its own tool"],
  ['await tools["check-hosts"]({})', "DestructiveAbility", "as its own tool"],
  ['import x from "tools"', "UnsupportedSyntax", "Imports"],
  ['await import("tools")', "UnsupportedSyntax", "Imports"],
  ['require("tools")', "ExecutionFailure", "require"],
  ["const x = ;", "ParseError", "Unexpected"],
] as const)("CLI failure: %s", (program, kind, message) => {
  using app = fixture();
  const out = app.run(`\n${program}`);
  expect(out).toMatchObject({ exitCode: 1, stdout: "" });
  expect(JSON.parse(out.stderr)).toMatchObject({
    kind,
    message: expect.stringContaining(message),
    line: 2,
  });
});

test("no ambient APIs or dynamic code", () => {
  using app = fixture();
  const out = app.run(`
    const values = [typeof process, typeof Bun, typeof fetch, typeof require, typeof globalThis, typeof setTimeout];
    try { new Function("return 1"); } catch { return values; }
  `);
  expect(JSON.parse(out.stdout)).toEqual({ value: Array(6).fill("undefined") });
});

test("parallel calls can catch declared errors; secrets are hidden before code sees them", async () => {
  using app = fixture();
  const dir = join(app.home, ".agents/abilities/echo");
  await Bun.write(
    join(dir, "contract.ts"),
    contract(
      "Echo",
      "echo",
      `
    secrets:{ CODE_TOKEN:"test" }, errors:[SecretMissing, Refused],`,
      `
    import { SecretMissing } from "suco";
    export class Refused extends Schema.TaggedError()("Refused", {reason:Schema.String}) {}`,
    ),
  );
  await Bun.write(
    join(dir, "live.ts"),
    live(
      "Echo",
      `Effect.gen(function* () {
    const ready = yield* Deferred.make();
    return Effect.fn(function* ({subject}, {secrets}) {
      const text = Redacted.value(yield* secrets.CODE_TOKEN);
      if (subject === "wait") {
        yield* Deferred.await(ready);
        return {result:text};
      }
      yield* Deferred.succeed(ready, undefined);
      return yield* Refused.make({reason:text});
    });
  })`,
      `import { Deferred, Redacted } from "effect"; import { Refused } from "./contract.ts";`,
    ),
  );
  const out = app.run(`
    const invoke = async subject => {
      try { return (await tools["echo"]({subject})).result; }
      catch(e) { return e._tag + ":" + e.reason; }
    };
    const values = await Promise.all(["wait","fail"].map(invoke));
    console.log(values.join(" "));
    return values;
  `);
  expect(out).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(out.stdout)).toEqual({
    value: ["<redacted>", "Refused:<redacted>"],
    logs: ["<redacted> Refused:<redacted>"],
  });
}, 10_000);

test.each([
  ['return "x".repeat(1000001)', "OutputLimit"],
  ['console.log("x".repeat(1000001))', "OutputLimit"],
  ["while (true) {}", "TimeoutExceeded"],
] as const)(
  "bounded execution: %s",
  (program, kind) => {
    using app = fixture();
    const out = app.run(program);
    expect(out).toMatchObject({ exitCode: 1, stdout: "" });
    expect(JSON.parse(out.stderr)).toMatchObject({ kind });
  },
  20_000,
);

test.each(["return", "timeout"])(
  "interrupt the ability process on %s",
  async (end) => {
    using app = fixture();
    const dir = join(app.home, ".agents/abilities/slow");
    await Bun.write(join(dir, "contract.ts"), contract("Slow", "slow"));
    await Bun.write(
      join(dir, "live.ts"),
      live(
        "Slow",
        `Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const ready = yield* Deferred.make();
        return ({subject}) => subject === "pid" ? Deferred.await(ready) : Effect.gen(function* () {
          const child = yield* spawner.spawn(ChildProcess.make("sleep", ["20"]));
          const result = String(child.pid);
          yield* Effect.promise(() => Bun.write("pid", result));
          yield* Deferred.succeed(ready, {result});
          yield* child.exitCode;
          return {result};
        }).pipe(Effect.scoped);
      })`,
        'import { Deferred } from "effect"; import { ChildProcess, ChildProcessSpawner } from "effect/process";',
      ),
    );
    const out = app.run(`
    const pending = tools["slow"]({subject:"start"});
    const {result} = await tools["slow"]({subject:"pid"});
    return ${end === "return" ? "result" : "await pending"};
  `);
    const pid = await Bun.file(join(app.home, "pid")).text();
    if (end === "return") {
      expect(JSON.parse(out.stdout)).toEqual({ value: pid });
    } else {
      expect(out).toMatchObject({ exitCode: 1, stdout: "" });
      expect(JSON.parse(out.stderr)).toMatchObject({ kind: "TimeoutExceeded" });
    }
    expect(() => process.kill(Number(pid), 0)).toThrow(/ESRCH/u);
  },
  20_000,
);

test.each([
  "data",
  'tools["validate-config"]({path:"absent",jsonSchema:data})',
])("depth limit on %s", (expression) => {
  using app = fixture();
  const out = app.run(
    `let data = {}; for(let i=0;i<45;i++)data={inner:data};return ${expression}`,
  );
  expect(out.exitCode).toBe(1);
  expect(JSON.parse(out.stderr).message).toContain("depth");
});
