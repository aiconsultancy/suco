import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Effect, FileSystem, Schema } from "effect";
import { McpProtocol, McpTest } from "effect/ai";
import { AbilityName } from "../src/ability/index.ts";
import { appLayer } from "../src/app/layer.ts";
import { mcpTools } from "../src/app/mcp.ts";
import { Catalogue } from "../src/catalogue/index.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const suco = (...args: ReadonlyArray<string>) => {
  const { exitCode, stdout, stderr } = Bun.spawnSync(
    ["bun", "src/main.ts", ...args],
    { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
  );
  return { exitCode, stdout: String(stdout), stderr: String(stderr) };
};

test("every ability folder is registered under its own name", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { abilities } = yield* Catalogue;
      const names = abilities.map(({ contract }) => contract.name);
      expect(names.every(Schema.is(AbilityName))).toBe(true);
      expect(names.toSorted()).toEqual(
        readdirSync(`${ROOT}/src/abilities`).toSorted(),
      );
    }).pipe(Effect.provide(appLayer)),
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
    }).pipe(Effect.provide(appLayer)),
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
    }).pipe(Effect.scoped, Effect.provide(appLayer)),
  ));

test("the CLI prints JSON to stdout and failures to stderr", () => {
  const shown = suco("show", "check-hosts");
  expect(shown.exitCode).toBe(0);
  expect(JSON.parse(shown.stdout)).toMatchObject({
    name: "check-hosts",
    uses: [
      { ability: "validate-config" },
      { ability: "ping-host" },
      { ability: "write-file" },
    ],
  });
  expect(shown.stdout).toContain("FileNotWritten");
  expect(suco("show", "ping-host").stdout).toContain('"pattern"');

  const failed = suco("run", "validate-config", "--input", "{}");
  expect(failed.exitCode).toBe(1);
  expect(failed.stdout).toBe("");
  expect(JSON.parse(failed.stderr)).toMatchObject({
    _tag: "InvalidAbilityInput",
    ability: "validate-config",
  });
});
