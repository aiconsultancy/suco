import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigProvider, Effect, FileSystem, Layer, Schema } from "effect";
import { McpProtocol, McpTest } from "effect/ai";
import { AbilityName } from "suco";
import { Catalogue } from "suco/catalogue";
import { appLayer, hostLayer } from "../src/layer.ts";
import { mcpTools } from "../src/mcp.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

/** The app, without a trace of the tests in the user's own history. */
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
const suco = sucoWith({ SUCO_DATA: "memory" });

test("every ability folder is registered under its own name", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { abilities } = yield* Catalogue;
      const names = abilities.map(({ contract }) => contract.name);
      expect(names.every(Schema.is(AbilityName))).toBe(true);
      expect(names.toSorted()).toEqual(
        [...new Bun.Glob("*/src/*/contract.ts").scanSync(`${ROOT}/providers`)]
          .map((path) => path.split("/")[2] ?? "")
          .toSorted(),
      );
    }).pipe(Effect.provide(testApp)),
  ));

test("search matches every word in names and descriptions", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const catalogue = yield* Catalogue;
      const find = (query: string) =>
        catalogue.search(query).map(({ contract }) => contract.name);
      expect(find("PING parallel")).toEqual(["check-hosts"]);
      expect(find("no-such-word")).toEqual([]);
      expect(find("")).toHaveLength(catalogue.abilities.length);
      const missing = yield* Effect.flip(catalogue.get("nope"));
      expect(missing.available).toContain("ping-host");
    }).pipe(Effect.provide(testApp)),
  ));

test("an agent finds, runs and inspects abilities over MCP", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = `${yield* fs.makeTempDirectoryScoped()}/note.txt`;
      const client = yield* McpTest.makeClient(mcpTools, {
        protocols: [McpProtocol.v2025_11_25],
      });

      const { tools } = yield* client.listTools();
      const hints = (name: string) =>
        tools.find((tool) => tool.name === name)?.annotations;
      expect(
        tools.find((tool) => tool.name === "check-hosts")?.description,
      ).toContain("Effect: destroys.");
      expect(hints("ping-host")).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
      });
      expect(hints("check-hosts")).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
      });

      const write = client.callTool({
        name: "write-file",
        arguments: { path, contents: "hi", overwrite: false },
      });
      expect((yield* write).structuredContent).toEqual({ path });
      const refused = yield* write;
      expect(refused.isError).toBe(true);
      expect(refused.content).toMatchObject([
        { text: expect.stringContaining("FileExists") },
      ]);

      const invalid = yield* client.callTool({
        name: "ping-host",
        arguments: { host: "-f" },
      });
      expect(invalid.isError).toBe(true);
      expect(invalid.content).toMatchObject([
        { text: expect.stringContaining('["host"]') },
      ]);

      const history = yield* client.callTool({
        name: "inspect-runs",
        arguments: { ability: "write-file" },
      });
      expect(history.structuredContent).toMatchObject({
        runs: [
          { steps: [{ ability: "write-file", status: "succeeded" }] },
          {
            steps: [
              { ability: "write-file", status: "failed", reason: "FileExists" },
            ],
          },
        ],
      });
    }).pipe(Effect.scoped, Effect.provide(testApp)),
  ));

test("the CLI prints JSON to stdout and failures to stderr", () => {
  const shown = suco("show", "check-hosts");
  expect(shown.exitCode).toBe(0);
  expect(JSON.parse(shown.stdout)).toMatchObject({
    name: "check-hosts",
    import: "suco/hosts",
    uses: [
      { ability: "validate-config" },
      { ability: "ping-host" },
      { ability: "write-file" },
    ],
  });
  expect(shown.stdout).toContain("FileNotWritten");
  expect(suco("show", "ping-host").stdout).toContain('"pattern"');
  // It uses two abilities that need the key.
  expect(JSON.parse(suco("show", "ensure-linear-issue").stdout)).toMatchObject({
    secrets: { LINEAR_API_KEY: expect.any(String) },
  });

  const failed = suco("run", "validate-config", "--input", "{}");
  expect(failed.exitCode).toBe(1);
  expect(failed.stdout).toBe("");
  expect(JSON.parse(failed.stderr)).toMatchObject({
    _tag: "InvalidAbilityInput",
    ability: "validate-config",
  });
});

test("the history is kept between commands, or the user is told why not", () => {
  const directory = mkdtempSync(join(tmpdir(), "suco-app-"));
  const file = join(directory, "file");
  writeFileSync(file, "");
  const ping = ["run", "ping-host", "--input", "{}"] as const;
  const inspect = [
    "run",
    "inspect-runs",
    "--input",
    '{"ability":"inspect-runs"}',
  ] as const;

  const kept = sucoWith({ SUCO_DATA: join(directory, "data") });
  expect(kept(...inspect).exitCode).toBe(0);
  expect(JSON.parse(kept(...inspect).stdout)).toMatchObject({
    runs: [
      {
        steps: [
          {
            status: "succeeded",
            startedAt: expect.stringMatching(/^\d{4}-.*Z$/u),
          },
        ],
      },
      { steps: [{ status: "running" }] },
    ],
  });

  const byDefault = sucoWith({ XDG_STATE_HOME: join(directory, "state") });
  expect(byDefault(...ping).exitCode).toBe(1);
  expect(readdirSync(join(directory, "state", "suco"))).toContain(
    "history.sqlite",
  );

  // Without a choice by the user, a home that is read-only is no reason to stop.
  const unusable = sucoWith({ XDG_STATE_HOME: file })(...inspect);
  expect(unusable.exitCode).toBe(0);
  expect(unusable.stderr).toContain("Run history is not kept");

  for (const [SUCO_DATA, named] of [
    [file, file],
    ["relative/path", "SUCO_DATA"],
  ] as const) {
    const refused = sucoWith({ SUCO_DATA })(...inspect);
    expect(refused.exitCode).toBe(1);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toContain(named);
  }
  rmSync(directory, { recursive: true });
}, 30_000);
