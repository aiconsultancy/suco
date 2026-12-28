import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem } from "effect";
import { asProgram, here } from "../../../../tests/fixtures/run.ts";

const PATH = process.env["PATH"];
const MAIN = resolve(import.meta.dir, "../../../cli/src/main.ts");

/** The text of a `contract.ts`. */
export const contract = (id: string, name: string, more = "", imports = "") => `
import { Schema } from "effect";
import { Ability } from "suco";
${imports}
export class ${id} extends Ability("${name}", {
  description: "Made for a test.",
  effect: "reads",
  input: { subject: Schema.String },
  output: { result: Schema.String },
  ${more}
}) {}
`;

/** The text of a `run.ts`. */
export const implementation = (id: string, build: string, imports = "") => `
import { Effect } from "effect";
import { ${id} } from "./contract.ts";
${imports}
export const ${id}Implementation = ${id}.implement(${build});
`;
export const HELLO =
  "Effect.succeed(({ subject }) => Effect.succeed({ result: `Hello ${subject}` }))";

export const sayHello = {
  "say-hello/contract.ts": contract("SayHello", "say-hello"),
  "say-hello/run.ts": implementation("SayHello", HELLO),
};
const FROM_SAY_HELLO = 'import { SayHello } from "../say-hello/contract.ts";';
/** It uses `sayHello`. */
export const greet = {
  "greet/contract.ts": contract(
    "Greet",
    "greet",
    "uses: [SayHello],",
    FROM_SAY_HELLO,
  ),
  "greet/run.ts": implementation(
    "Greet",
    "SayHello.pipe(Effect.map((sayHello) => sayHello))",
    FROM_SAY_HELLO,
  ),
};

interface Output {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
}

/** The environment that a command of a test gets for the home folder `home`. */
export const envAt = (home: string) => ({
  PATH,
  HOME: home,
  XDG_CONFIG_HOME: `${home}/.config`,
  TMPDIR: home,
  XDG_STATE_HOME: `${home}/.local/state`,
  SUCO_DATA: "memory",
  // Git sets these when it runs a hook, for example before a commit.
  GIT_DIR: `${home}/project/.git`,
  GIT_INDEX_FILE: `${home}/project/.git/index`,
  GIT_COMMON_DIR: `${home}/project/.git`,
  GIT_OBJECT_DIRECTORY: `${home}/project/.git/objects`,
});

export type Files = Readonly<Record<string, string>>;

/** Run `use` in a temporary home with the abilities in `files`. */
const withHome = <A, E>(
  files: Files,
  use: (home: string) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    // Many people keep such folders in one place, and link to them.
    yield* fs.makeDirectory(`${home}/dotfiles/agents`, { recursive: true });
    yield* fs.symlink(`${home}/dotfiles/agents`, `${home}/.agents`);
    yield* write(`${home}/.agents/abilities`, files);
    return yield* use(home);
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise);

/** Run `use` with the suco command of a user who has these abilities. */
export const withAbilities = <A, E>(
  files: Files,
  use: (
    suco: (...args: ReadonlyArray<string>) => Output,
    home: string,
    start: (...args: ReadonlyArray<string>) => {
      readonly exited: Promise<number>;
    },
    sucoIn: (folder: string, ...args: ReadonlyArray<string>) => Output,
  ) => Effect.Effect<A, E>,
) =>
  withHome(files, (home) =>
    Effect.gen(function* () {
      // Not with the flags in the first line of the file, as in the README.
      const command = [process.execPath, MAIN];
      const options = {
        cwd: home,
        env: envAt(home),
        stdout: "pipe",
        stderr: "pipe",
      } as const;
      const sucoIn = (cwd: string, ...args: ReadonlyArray<string>) => {
        const { stdout, stderr, exitCode } = Bun.spawnSync(
          [...command, ...args],
          { ...options, cwd },
        );
        return { stdout: String(stdout), stderr: String(stderr), exitCode };
      };
      return yield* use(
        (...args) => sucoIn(home, ...args),
        home,
        (...args) => Bun.spawn([...command, ...args], options),
        sucoIn,
      );
    }),
  );

/** A CLI scenario gets its own home, Git settings and trust store. */
export const scenario = (
  name: string,
  use: Parameters<typeof withAbilities>[1],
  files: Files = {},
) => test(name, () => withAbilities(files, use), 60_000);

/** Run `use` with an isolated home and the command in this process. */
export const withAbilitiesHere = <A, E>(
  files: Files,
  use: (
    suco: (...args: ReadonlyArray<string>) => Effect.Effect<Output>,
    home: string,
    start: (...args: ReadonlyArray<string>) => {
      readonly exited: Promise<number>;
    },
    sucoIn: (
      folder: string,
      ...args: ReadonlyArray<string>
    ) => Effect.Effect<Output>,
    program: (...args: ReadonlyArray<string>) => Effect.Effect<Output>,
    programIn: (
      folder: string,
      ...args: ReadonlyArray<string>
    ) => Effect.Effect<Output>,
  ) => Effect.Effect<A, E>,
) =>
  withHome(files, (home) => {
    const env = envAt(home);
    const command = (folder: string, args: ReadonlyArray<string>) =>
      Effect.promise(() => here(args, { folder, env }));
    /** A fresh process, for code that changes in the same folder. */
    const fresh = (folder: string, args: ReadonlyArray<string>) =>
      Effect.promise(() => asProgram(args, { folder, env }));
    return use(
      (...args) => command(home, args),
      home,
      (...args) => ({
        exited: asProgram(args, { folder: home, env }).then(
          ({ exitCode }) => exitCode,
        ),
      }),
      (folder, ...args) => command(folder, args),
      (...args) => fresh(home, args),
      (folder, ...args) => fresh(folder, args),
    );
  });

/** Like `scenario`, but its command runs in the process of the test. */
export const scenarioHere = (
  name: string,
  use: Parameters<typeof withAbilitiesHere>[1],
  files: Files = {},
) => test(name, () => withAbilitiesHere(files, use), 60_000);

export const write = (folder: string, files: Files) =>
  Effect.forEach(Object.entries(files), ([path, text]) =>
    Effect.promise(() => Bun.write(`${folder}/${path}`, text)),
  );

export const git = (folder: string, ...args: ReadonlyArray<string>) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [
      "git",
      "-c",
      "init.defaultBranch=main",
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@localhost",
      ...args,
    ],
    { cwd: folder, env: { PATH } },
  );
  expect({ stderr: String(stderr), exitCode }).toEqual({
    stderr: "",
    exitCode: 0,
  });
  return String(stdout).trim();
};

/** Commit `files` in the repository `folder`, and get the hash. */
export const commit = Effect.fnUntraced(function* (
  folder: string,
  files: Files,
) {
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "--quiet");
  git(folder, "config", "user.email", "t@localhost");
  yield* write(folder, files);
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--message=test");
  return git(folder, "rev-parse", "HEAD");
});

export const inFolder = (folder: string, files: Files): Files =>
  Object.fromEntries(
    Object.entries(files).map(([path, text]) => [`${folder}/${path}`, text]),
  );
