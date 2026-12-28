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
import { Effect } from "effect";
import { addFor } from "../../../tests/fixtures/add.ts";
import { API_KEY, linearWorkspace } from "../../../tests/fixtures/linear.ts";
import { asProgram, here } from "../../../tests/fixtures/run.ts";

const home = mkdtempSync(join(tmpdir(), "suco-secrets-"));
const dir = join(home, ".config/suco");
const file = join(dir, "secrets.env");
addFor(home, "linear");
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const report = async (env: Readonly<Record<string, string>>, how = here) => {
  const { stdout, stderr } = await how(
    [
      "run",
      "ensure-linear-issue",
      "--input",
      '{"team":"ENG","title":"Disk is full"}',
    ],
    {
      folder: home,
      env: {
        XDG_CONFIG_HOME: join(home, ".config"),
        SUCO_DATA: "memory",
        ...env,
      },
    },
  );
  return { stdout, stderr };
};

test(
  "a secret comes from secrets.env or first from env, warns on open perms, and never leaks",
  () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { url } = yield* linearWorkspace;
        const run = (env: Readonly<Record<string, string>> = {}, how = here) =>
          Effect.promise(() => report({ LINEAR_API_URL: url, ...env }, how));

        expect((yield* run()).stderr).toContain("LINEAR_API_KEY is not set");

        mkdirSync(dir, { recursive: true });
        writeFileSync(file, `LINEAR_API_KEY=${API_KEY}\n`, { mode: 0o600 });
        expect(yield* run()).toMatchObject({
          stdout: expect.stringContaining("ENG-1"),
          stderr: "",
        });

        const wrong = yield* run(
          { LINEAR_API_KEY: "lin_api_wrong" },
          asProgram,
        );
        expect(wrong.stderr).toContain("LinearAccessDenied");
        expect(wrong.stderr).not.toContain("lin_api_wrong");

        chmodSync(file, 0o644);
        const open = yield* run();
        expect(open.stdout).toContain("ENG-1");
        expect(open.stderr).toContain("chmod 600");
        expect(open.stderr).not.toContain(API_KEY);

        rmSync(file);
        mkdirSync(file, { mode: 0o700 });
        const unreadable = yield* run();
        expect(unreadable.stdout).toBe("");
        expect(unreadable.stderr).toContain(
          "The file with secrets is not used",
        );
        expect(unreadable.stderr).toContain("LINEAR_API_KEY is not set");
      }).pipe(Effect.scoped),
    ),
  30_000,
);
