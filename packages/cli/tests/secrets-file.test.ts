import { afterAll, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import {
  API_KEY,
  linearWorkspace,
} from "../../../providers/linear/tests/fixtures/linear.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "suco-secrets-"));
const directory = join(home, ".config/suco");
const file = join(directory, "secrets.env");
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

/** Report a problem to Linear in a process of its own, as an agent does. */
const report = async (env: Readonly<Record<string, string>>) => {
  const input = '{"team":"ENG","title":"Disk is full"}';
  const suco = Bun.spawn(
    [MAIN, "run", "ensure-linear-issue", "--input", input],
    {
      cwd: home,
      env: {
        PATH: process.env["PATH"],
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        SUCO_DATA: "memory",
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(suco.stdout).text(),
    new Response(suco.stderr).text(),
  ]);
  return { stdout, stderr };
};

test(
  "a secret comes from the file of the user, or first from a variable",
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { url } = yield* linearWorkspace;
        const run = (env: Readonly<Record<string, string>> = {}) =>
          Effect.promise(() => report({ LINEAR_API_URL: url, ...env }));

        expect((yield* run()).stderr).toContain("LINEAR_API_KEY is not set");

        mkdirSync(directory, { recursive: true });
        writeFileSync(file, `LINEAR_API_KEY=${API_KEY}\n`, { mode: 0o600 });
        const fromFile = yield* run();
        expect(fromFile.stdout).toContain("ENG-1");
        expect(fromFile.stderr).toBe("");

        const fromVariable = yield* run({ LINEAR_API_KEY: "lin_api_wrong" });
        expect(fromVariable.stderr).toContain("LinearAccessDenied");
        expect(fromVariable.stderr).not.toContain("lin_api_wrong");

        chmodSync(file, 0o644);
        const open = yield* run();
        expect(open.stdout).toContain("ENG-1");
        expect(open.stderr).toContain("chmod 600");
        expect(open.stderr).not.toContain(API_KEY);

        // Abilities that need no secret still work.
        rmSync(file);
        mkdirSync(file, { mode: 0o700 });
        const unreadable = yield* run();
        // Stdout is only for results.
        expect(unreadable.stdout).toBe("");
        expect(unreadable.stderr).toContain(
          "The file with secrets is not used",
        );
        expect(unreadable.stderr).toContain("LINEAR_API_KEY is not set");
      }).pipe(Effect.scoped),
    ),
  30_000,
);
