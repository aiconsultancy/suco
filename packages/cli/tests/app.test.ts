import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ConfigProvider,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Schema,
} from "effect";
import { McpProtocol, McpTest } from "effect/ai";
import { Ability, AbilityName } from "suco";
import { Catalogue } from "suco/catalogue";
import { RunLog } from "suco/runs";
import { provider as secrets } from "suco/secrets";
import { here } from "../../../tests/fixtures/run.ts";
import { AppConfig } from "../src/config.ts";
import { appLayer, hostLayer } from "../src/layer.ts";
import { mcpTools } from "../src/mcp.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const testApp = appLayer.pipe(
  Layer.provideMerge(hostLayer),
  Layer.provide(
    ConfigProvider.layer(
      ConfigProvider.fromEnv({ env: { SUCO_DATA: "memory" } }),
    ),
  ),
);

const sucoWith =
  (env: Readonly<Record<string, string>>) =>
  (...args: ReadonlyArray<string>) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync(
      ["bun", "packages/cli/src/main.ts", ...args],
      {
        cwd: ROOT,
        env: { PATH: process.env["PATH"], ...env },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    return { exitCode, stdout: String(stdout), stderr: String(stderr) };
  };

const sucoHere =
  (env: Readonly<Record<string, string>>) =>
  async (...args: ReadonlyArray<string>) => {
    try {
      return await here(args, {
        folder: ROOT,
        env: { HOME: undefined, SUCO_DATA: undefined, ...env },
      });
    } catch (error) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
      };
    }
  };

test("AppConfig, catalogue registration, and word search work", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const readLevel = (env: Record<string, string>) =>
        AppConfig.pipe(
          Effect.map((c) => c.logLevel),
          Effect.provide(
            Layer.fresh(AppConfig.layer).pipe(
              Layer.provide(
                ConfigProvider.layer(ConfigProvider.fromUnknown(env)),
              ),
            ),
          ),
        );
      expect(yield* readLevel({})).toBe("Warn");
      expect(yield* readLevel({ LOG_LEVEL: "Debug" })).toBe("Debug");
      expect(
        Exit.isFailure(yield* Effect.exit(readLevel({ LOG_LEVEL: "loud" }))),
      ).toBe(true);

      const catalogue = yield* Catalogue;
      const names = catalogue.abilities.map(({ contract }) => contract.name);
      expect(names.every(Schema.is(AbilityName))).toBe(true);
      // Agents do not see the secret readers.
      const readers = secrets.abilities.map(({ contract }) => contract.name);
      expect(names).not.toContain("read-1password-secret");
      expect([...names, ...readers].toSorted()).toEqual(
        [...new Bun.Glob("*/src/*/contract.ts").scanSync(`${ROOT}/providers`)]
          .map((p) => p.split("/")[2] ?? "")
          .toSorted(),
      );
      const find = (q: string) =>
        catalogue.search(q).map(({ contract }) => contract.name);
      expect(find("PING parallel")).toEqual(["check-hosts"]);
      expect(find("no-such-word")).toEqual([]);
      expect(find("")).toHaveLength(catalogue.abilities.length);
      expect((yield* Effect.flip(catalogue.get("nope"))).available).toContain(
        "ping-host",
      );
    }).pipe(Effect.provide(testApp)),
  ));

test("MCP exposes annotations, runs abilities, records history, and handles empty input", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = `${yield* fs.makeTempDirectoryScoped()}/note.txt`;
      const client = yield* McpTest.makeClient(mcpTools, {
        protocols: [McpProtocol.v2025_11_25],
      });
      const { tools } = yield* client.listTools();
      const tool = (name: string) => tools.find((t) => t.name === name);
      for (const [name, destructiveHint] of [
        ["code", false],
        ["create-ability", false],
        ["write-file", false],
        ["replace-file", true],
      ] as const) {
        expect(tool(name)?.annotations).toMatchObject({
          readOnlyHint: false,
          destructiveHint,
        });
      }
      expect(tool("check-hosts")?.description).toContain("Effect: destroys.");
      // Suco checks these rules, so an agent does not have to read them.
      const { inputSchema, outputSchema } = tool("ping-host") ?? {};
      const host = { type: "string" };
      const string = { type: "string" };
      const _suco = {
        type: "object",
        properties: { session: string, trace: string },
        additionalProperties: false,
      };
      expect(inputSchema?.["properties"]).toEqual({ host, _suco });
      expect(tool("code")?.inputSchema["properties"]).toEqual({
        program: string,
        _suco,
      });
      expect(outputSchema).toMatchObject({ properties: { host } });
      const pattern = ["properties", "host", "pattern"];
      expect(inputSchema).not.toHaveProperty(pattern);
      expect(outputSchema).not.toHaveProperty(pattern);
      expect(outputSchema).not.toHaveProperty("additionalProperties");
      expect(tool("ping-host")?.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
      });
      expect(tool("check-hosts")?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
      });

      expect(tool("write-file")?.inputSchema).toMatchObject({
        additionalProperties: false,
      });
      expect(
        yield* client.callTool({
          name: "write-file",
          arguments: { path, contents: "hi", mdoe: "w", dryrun: true },
        }),
      ).toMatchObject({
        isError: true,
        content: [
          { text: expect.stringMatching(/\["mdoe"\].*\["dryrun"\]/su) },
        ],
      });

      expect(
        yield* client.callTool({
          name: "code",
          arguments: { program: "return 1", timeout: 5 },
        }),
      ).toMatchObject({
        isError: true,
        content: [{ text: expect.stringContaining('["timeout"]') }],
      });

      // The first of these calls wrote nothing.
      const write = client.callTool({
        name: "write-file",
        arguments: { path, contents: "hi" },
      });
      expect((yield* write).structuredContent).toEqual({ path });
      expect(yield* write).toMatchObject({
        isError: true,
        content: [{ text: expect.stringContaining("FileExists") }],
      });
      expect(
        yield* client.callTool({
          name: "ping-host",
          arguments: { host: "-f" },
        }),
      ).toMatchObject({
        isError: true,
        content: [{ text: expect.stringContaining('["host"]') }],
      });
      expect(
        (yield* client.callTool({
          name: "inspect-runs",
          arguments: { ability: "write-file" },
        })).structuredContent,
      ).toMatchObject({
        runs: [
          { steps: [{ ability: "write-file", status: "succeeded" }] },
          {
            steps: [
              { ability: "write-file", status: "failed", reason: "FileExists" },
            ],
          },
        ],
      });

      class Answer extends Ability("answer", {
        description: "Return the answer.",
        effect: "reads",
        input: {},
        output: { answer: Schema.Int },
      }) {}
      const AnswerImplementation = Answer.implement(
        Effect.succeed(() => Effect.succeed({ answer: 42 })),
      );
      yield* Effect.gen(function* () {
        const c = yield* McpTest.makeClient(mcpTools, {
          protocols: [McpProtocol.v2025_11_25],
        });
        expect(
          (yield* c.callTool({ name: "answer", arguments: {} }))
            .structuredContent,
        ).toEqual({ answer: 42 });
        const { invoke } = yield* (yield* Catalogue).get("answer");
        for (const bad of [{ extra: 1 }, [], 5]) {
          expect((yield* Effect.flip(invoke(bad)))._tag).toBe(
            "InvalidAbilityInput",
          );
        }
      }).pipe(
        Effect.provide(
          Catalogue.layer([AnswerImplementation]).pipe(
            Layer.provide(RunLog.layerNoop),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(testApp)),
  ));

test("CLI prints JSON, formats errors on stderr, and validates SUCO_DATA", async () => {
  const suco = sucoHere({ SUCO_DATA: "memory" });
  const shown = await suco("show", "check-hosts");
  expect(shown.exitCode).toBe(0);
  expect(JSON.parse(shown.stdout)).toMatchObject({
    name: "check-hosts",
    import:
      'import { ConfigInvalid, ConfigUnreadable, FileNotWritten } from "suco/files";\nimport { CheckHosts, PingUnavailable } from "suco/hosts";',
    uses: [
      { ability: "validate-config" },
      { ability: "ping-host" },
      { ability: "replace-file" },
    ],
  });
  expect(shown.stdout).toContain("FileNotWritten");
  expect((await suco("show", "ping-host")).stdout).toContain('"pattern"');
  expect(
    JSON.parse((await suco("show", "find-shared-abilities")).stdout),
  ).toMatchObject({
    secrets: { GITHUB_TOKEN: expect.any(String) },
  });

  const failed = await suco("run", "validate-config", "--input", "{}");
  expect({ exitCode: failed.exitCode, stdout: failed.stdout }).toEqual({
    exitCode: 1,
    stdout: "",
  });
  expect(JSON.parse(failed.stderr)).toMatchObject({
    _tag: "InvalidAbilityInput",
    ability: "validate-config",
  });

  const dir = mkdtempSync(join(tmpdir(), "suco-app-"));
  try {
    const file = join(dir, "file");
    writeFileSync(file, "");
    const inspect = [
      "run",
      "inspect-runs",
      "--input",
      '{"ability":"inspect-runs"}',
    ] as const;
    expect(
      (
        await sucoHere({ XDG_STATE_HOME: join(dir, "state") })(
          "run",
          "ping-host",
          "--input",
          "{}",
        )
      ).exitCode,
    ).toBe(1);
    expect(readdirSync(join(dir, "state", "suco"))).toContain("history.sqlite");

    const unusable = sucoWith({ XDG_STATE_HOME: file })(...inspect);
    expect(unusable.exitCode).toBe(0);
    expect(unusable.stderr).toContain("Run history is not kept");

    for (const [SUCO_DATA, named] of [
      [file, file],
      ["relative/path", "SUCO_DATA"],
    ] as const) {
      const refused = sucoWith({ SUCO_DATA })(...inspect);
      expect({ exitCode: refused.exitCode, stdout: refused.stdout }).toEqual({
        exitCode: 1,
        stdout: "",
      });
      expect(refused.stderr).toContain(named);
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
}, 30_000);

test("validate SUCO_PROJECT only for a bucket", async () => {
  const env = { SUCO_DATA: "memory", SUCO_PROJECT: "?" };
  expect((await sucoHere(env)("state", "watch-hosts")).exitCode).toBe(0);
  expect(
    (
      await sucoHere({ ...env, SUCO_STATE: "s3://test" })(
        "state",
        "watch-hosts",
      )
    ).stderr,
  ).toContain("Invalid SUCO_PROJECT");
});
