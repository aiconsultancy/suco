import { fileURLToPath } from "node:url";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem } from "effect";

const PATH = process.env["PATH"];
const MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));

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

/** The text of a `live.ts`. */
export const live = (id: string, build: string, imports = "") => `
import { Effect } from "effect";
import { ${id} } from "./contract.ts";
${imports}
export const ${id}Live = ${id}.live(${build});
`;
export const HELLO =
  "Effect.succeed(({ subject }) => Effect.succeed({ result: `Hello ${subject}` }))";

interface Output {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
}

/** Run `use` with the suco command of a user who has these abilities. */
export const withAbilities = <A, E>(
  files: Readonly<Record<string, string>>,
  use: (
    suco: (...args: ReadonlyArray<string>) => Output,
    home: string,
    start: (...args: ReadonlyArray<string>) => {
      readonly exited: Promise<number>;
    },
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    // Many people keep such folders in one place, and link to them.
    yield* fs.makeDirectory(`${home}/dotfiles/agents`, { recursive: true });
    yield* fs.symlink(`${home}/dotfiles/agents`, `${home}/.agents`);
    for (const [path, text] of Object.entries(files)) {
      const file = `${home}/.agents/abilities/${path}`;
      yield* fs.makeDirectory(file.slice(0, file.lastIndexOf("/")), {
        recursive: true,
      });
      yield* fs.writeFileString(file, text);
    }
    // Not with the flags in the first line of the file, as in the README.
    const command = ["bun", MAIN];
    const options = {
      cwd: home,
      env: {
        PATH,
        HOME: home,
        SUCO_DATA: "memory",
        // Git sets these when it runs a hook, for example before a commit.
        GIT_DIR: `${home}/project/.git`,
        GIT_INDEX_FILE: `${home}/project/.git/index`,
      },
      stdout: "pipe",
      stderr: "pipe",
    } as const;
    return yield* use(
      (...args) => {
        const { stdout, stderr, exitCode } = Bun.spawnSync(
          [...command, ...args],
          options,
        );
        return { stdout: String(stdout), stderr: String(stderr), exitCode };
      },
      home,
      (...args) => Bun.spawn([...command, ...args], options),
    );
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise);
