import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directory = await mkdtemp(join(tmpdir(), "suco-worker-"));
afterAll(() => rm(directory, { recursive: true, force: true }));

/** Cloudflare refuses these while a Worker loads. */
const STRICT = `
const refuse = (name) => () => {
  throw new Error(name + " is not allowed while a Worker loads");
};
for (const name of ["randomUUID", "getRandomValues"]) {
  Object.defineProperty(crypto, name, { value: refuse(name) });
}
Math.random = refuse("Math.random");
globalThis.fetch = refuse("fetch");
globalThis.setTimeout = refuse("setTimeout");
`;

const ENTRY = `
import { Effect, Schema } from "effect";
import { Ability } from "suco";
import { InspectRunsLive } from "suco/history";
import { Linear } from "suco/linear";
import { Subspace } from "suco/subspace";
import { asTool, runStep, sqlHistory, sqlState } from "suco/alchemy";
class Hello extends Ability("hello", {
  description: "Say hello.",
  effect: "reads",
  input: { name: Schema.String },
  output: { text: Schema.String },
}) {}
Hello.live(Effect.succeed(({ name }) => Effect.succeed({ text: name })));
console.log(asTool(Hello).toolName, typeof runStep);
console.log(InspectRunsLive.contract.name, typeof sqlHistory(), typeof sqlState);
console.log(typeof Linear.layer, typeof Subspace.layer);
console.log(typeof Subspace.layerWithToken);
`;

test("a Worker can load abilities and the Alchemy bridge", async () => {
  // In the repository, so that `suco` is this package.
  const entry = join(import.meta.dir, "worker-entry.ts");
  const { success, outputs, logs } = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: ENTRY },
    outdir: directory,
    // It refuses each module of Bun, such as `bun:sqlite`.
    target: "browser",
    conditions: ["worker"],
  });
  expect(logs.map(String)).toEqual([]);
  expect(success).toBe(true);

  const strict = join(directory, "strict.js");
  await Bun.write(strict, STRICT);
  const { stdout, stderr } = Bun.spawnSync([
    process.execPath,
    "--preload",
    strict,
    String(outputs[0]?.path),
  ]);
  expect(stderr.toString()).toBe("");
  expect(stdout.toString().trim()).toBe(
    "hello function\ninspect-runs object object\nobject object\nobject",
  );
});
