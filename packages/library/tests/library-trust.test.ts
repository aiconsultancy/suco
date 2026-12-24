import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { Effect } from "effect";
import {
  commit,
  git,
  greet,
  HELLO,
  inFolder,
  live,
  sayHello,
  withAbilities,
  write,
} from "./fixtures/own-abilities.ts";

const FOLDER = ".agents/abilities";
const INPUT = ["--input", '{"subject":"you"}'] as const;

/** `sayHello`, but it leaves a file when its code runs. */
const leavesFile = (path: string, hello = HELLO) => ({
  ...sayHello,
  "say-hello/live.ts": live(
    "SayHello",
    hello,
    `await Bun.write("${path}", "");`,
  ),
});

test(
  "an ability of a project runs only as the user trusted it",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = `${home}/work`;
        const ran = `${home}/ran`;
        const files = { ...leavesFile(ran), ...greet };
        yield* commit(project, inFolder(FOLDER, files));
        const run = (folder = project) =>
          sucoIn(folder, "run", "greet", ...INPUT);

        const before = run();
        expect(before.exitCode).toBe(1);
        // One warning for both, without a command that trusts both.
        expect(before.stderr.match(/WARN/gu)).toHaveLength(1);
        expect(before.stderr).toContain("as they are now: greet, say-hello.");
        expect(before.stderr).toContain("then run: suco trust <name>\n");
        expect(existsSync(ran)).toBe(false);

        // This includes the ability that it uses, and does not run them.
        const trusted = sucoIn(project, "trust", "greet");
        expect(trusted).toMatchObject({ stderr: "", exitCode: 0 });
        expect(trusted.stdout).toContain('"say-hello"');
        expect(run()).toMatchObject({
          stdout: expect.stringContaining('"Hello you"'),
          stderr: "",
        });
        expect(existsSync(ran)).toBe(true);

        // It is the same project in another folder or worktree of it.
        mkdirSync(`${project}/src`);
        git(project, "worktree", "add", "--quiet", `${home}/tree`);
        for (const folder of [`${project}/src`, `${home}/tree`]) {
          expect(run(folder)).toMatchObject({ stderr: "", exitCode: 0 });
        }

        // Neither the new nor the old code runs until the user trusts it again.
        rmSync(ran);
        const next = leavesFile(ran, HELLO.replace("Hello", "Hi"));
        yield* write(`${project}/${FOLDER}`, next);
        const changed = run();
        expect(changed.exitCode).toBe(1);
        expect(changed.stderr).toContain("as they are now: greet, say-hello.");
        expect(existsSync(ran)).toBe(false);
        expect(run(`${home}/tree`).stdout).toContain('"Hello you"');

        // This is not trust in the ability that uses it.
        expect(sucoIn(project, "trust", "say-hello").exitCode).toBe(0);
        expect(run().stdout).toBe("");
        expect(sucoIn(project, "trust", "greet").exitCode).toBe(0);
        expect(run().stdout).toContain('"Hi you"');
      }),
    ),
  60_000,
);

test(
  "a trusted ability cannot start code that the user did not trust",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = `${home}/work`;
        const ran = `${home}/ran`;
        // The specifier is not visible to the scan of the imports.
        const hidden = `
          const path = ["..", "other", "run.ts"].join("/");
          export const loaded = await import(path).then(() => "yes", () => "no");
        `;
        const build = HELLO.replace("Hello ${subject}", "loaded: ${loaded}");
        const files = {
          ...sayHello,
          "say-hello/live.ts": live("SayHello", build, hidden),
          "other/run.ts": `await Bun.write("${ran}", "");`,
        };
        yield* commit(project, inFolder(FOLDER, files));
        expect(sucoIn(project, "trust", "say-hello").exitCode).toBe(0);
        expect(sucoIn(project, "run", "say-hello", ...INPUT)).toMatchObject({
          stdout: expect.stringContaining("loaded: no"),
          stderr: "",
        });
        expect(existsSync(ran)).toBe(false);
      }),
    ),
  60_000,
);

test(
  "suco trust refuses what it cannot copy as it is",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = `${home}/work`;
        const abilities = `${project}/${FOLDER}`;
        yield* commit(project, {
          ...inFolder(FOLDER, {
            ...sayHello,
            "plain/contract.ts": "",
            "plain/live.ts": "",
            "deep/contract.ts": "",
            "deep/live.ts": "",
            "deep/more/code.ts": "",
            "write-file/contract.ts": "",
            "write-file/live.ts": "",
            "far/contract.ts": 'import "../../../code.ts";',
            "far/live.ts": "",
          }),
          "code.ts": "",
        });
        symlinkSync(`${project}/code.ts`, `${abilities}/say-hello/link.ts`);
        symlinkSync(`${abilities}/plain`, `${abilities}/linked`);
        symlinkSync(`${project}/code.ts`, `${abilities}/deep/more/link.ts`);
        const reasons = {
          "say-hello": "say-hello has a link",
          linked: "linked has a link",
          deep: "deep has a link",
          "write-file": "Suco has its own ability write-file",
          far: "not in the folder of an ability",
          missing: "no ability missing",
        };
        for (const [name, reason] of Object.entries(reasons)) {
          const { stderr, exitCode } = sucoIn(project, "trust", name);
          expect(exitCode).toBe(1);
          expect(stderr).toContain(reason);
        }
      }),
    ),
  60_000,
);

test(
  "an ability of the user counts more than one of a project",
  () =>
    withAbilities({ ...sayHello }, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = `${home}/work`;
        const theirs = {
          ...sayHello,
          "say-hello/live.ts": live("SayHello", HELLO.replace("Hello", "Hi")),
          // Suco has its own.
          "write-file/contract.ts": "",
          "write-file/live.ts": "",
        };
        yield* commit(project, inFolder(FOLDER, theirs));
        const run = () => sucoIn(project, "run", "say-hello", ...INPUT);
        // Trust would not help, so Suco does not ask for it.
        const before = run();
        expect(before.stdout).toContain('"Hello you"');
        expect(before.stderr.match(/WARN/gu)).toHaveLength(1);
        expect(before.stderr).toContain(
          "other abilities have their names: say-hello, write-file",
        );
        expect(before.stderr).not.toContain("suco trust");

        expect(sucoIn(project, "trust", "say-hello").exitCode).toBe(0);
        expect(run()).toMatchObject({
          stdout: expect.stringContaining('"Hello you"'),
          stderr: expect.stringContaining(
            "other abilities have their names: say-hello",
          ),
        });
      }),
    ),
  60_000,
);

test(
  "suco runs its copy only if it is whole, and trust repairs it",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = `${home}/work`;
        yield* commit(project, inFolder(FOLDER, sayHello));
        const run = () => sucoIn(project, "run", "say-hello", ...INPUT);
        const trust = () => sucoIn(project, "trust", "say-hello");
        expect(trust().exitCode).toBe(0);

        const trusted = `${home}/.local/state/suco/trusted`;
        const copy = `${trusted}/${readdirSync(trusted).join()}/say-hello`;
        const damage = {
          "live.ts": live("SayHello", HELLO.replace("Hello", "Hi")),
          ".origin.json": "{",
        };
        for (const [file, text] of Object.entries(damage)) {
          yield* write(copy, { [file]: text });
          expect(run()).toMatchObject({
            stderr: expect.stringContaining("then run: suco trust say-hello"),
            exitCode: 1,
          });
          expect(trust()).toMatchObject({ stderr: "", exitCode: 0 });
          expect(run()).toMatchObject({
            stdout: expect.stringContaining('"Hello you"'),
            stderr: "",
          });
        }
      }),
    ),
  60_000,
);

test(
  "an ability that suco cannot read does not stop the others",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = `${home}/work`;
        const files = {
          ...sayHello,
          "closed/contract.ts": "",
          "closed/live.ts": "",
          notes: "",
        };
        yield* commit(project, inFolder(FOLDER, files));
        const closed = `${project}/${FOLDER}/closed`;
        chmodSync(closed, 0o000);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            chmodSync(closed, 0o755);
          }),
        );
        expect(sucoIn(project, "trust", "say-hello").exitCode).toBe(0);
        const { stdout, stderr } = sucoIn(
          project,
          "run",
          "say-hello",
          ...INPUT,
        );
        expect(stdout).toContain('"Hello you"');
        expect(stderr).toContain("as they are now: closed.");
        // It is a file, and not the folder of an ability.
        expect(stderr).not.toContain("notes");
        expect(sucoIn(project, "trust", "closed")).toMatchObject({
          stderr: expect.stringContaining("AbilitiesNotAdded"),
          exitCode: 1,
        });
      }).pipe(Effect.scoped),
    ),
  60_000,
);

test(
  "abilities in the home directory are of the user, also if it is a project",
  () =>
    withAbilities({ ...sayHello }, (suco, home) =>
      Effect.sync(() => {
        git(home, "init", "--quiet");
        expect(suco("run", "say-hello", ...INPUT)).toMatchObject({
          stdout: expect.stringContaining('"Hello you"'),
          stderr: "",
        });
      }),
    ),
  60_000,
);
