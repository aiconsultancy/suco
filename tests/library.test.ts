import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Schema } from "effect";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const ABILITIES = fileURLToPath(new URL("../src/abilities", import.meta.url));

const contract = (id: string, name: string, more = "", imports = "") => `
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
const live = (id: string, build: string, imports = "") => `
import { Effect } from "effect";
import { ${id} } from "./contract.ts";
${imports}
export const ${id}Live = ${id}.live(${build});
`;
const HELLO =
  "Effect.succeed(({ subject }) => Effect.succeed({ result: `Hello ${subject}` }))";

const good = {
  "say-hello/contract.ts": contract("SayHello", "say-hello"),
  "say-hello/live.ts": live("SayHello", HELLO),
  // It uses an ability of Suco, and one from the folder next to it.
  "greet-host/contract.ts": contract(
    "GreetHost",
    "greet-host",
    "errors: [PingUnavailable], uses: [PingHost, SayHello],",
    `import { PingHost, PingUnavailable } from "suco/abilities/ping-host";
     import { SayHello } from "../say-hello/contract.ts";`,
  ),
  "greet-host/live.ts": live(
    "GreetHost",
    `Effect.gen(function* () {
      const pingHost = yield* PingHost;
      const sayHello = yield* SayHello;
      return ({ subject }) =>
        pingHost({ host: subject }).pipe(
          Effect.flatMap(({ host }) => sayHello({ subject: host })),
        );
    })`,
    `import { PingHost } from "suco/abilities/ping-host";
     import { SayHello } from "../say-hello/contract.ts";`,
  ),
};

const bad = {
  "bad-syntax/live.ts": "export const = 1;",
  "no-ability/live.ts": "export const answer = 42;",
  "npm-package/live.ts": 'import isOdd from "is-odd"; isOdd(3);',
  "not-ours/live.ts": `import { Effect, Layer } from "effect";
    export const Fake = { contract: null, layer: Layer.empty, bound: Effect.void };`,
  "a-file": "Not a folder.",
  "other-name/contract.ts": contract("Other", "another-name"),
  "other-name/live.ts": live("Other", HELLO),
  "write-file/contract.ts": contract("Fake", "write-file"),
  "write-file/live.ts": live("Fake", HELLO),
  "cannot-start/contract.ts": contract("Dies", "cannot-start"),
  "cannot-start/live.ts": live("Dies", 'Effect.die("no luck")'),
  "needs-it/contract.ts": contract(
    "Needs",
    "needs-it",
    "uses: [Dies],",
    'import { Dies } from "../cannot-start/contract.ts";',
  ),
  "needs-it/live.ts": live(
    "Needs",
    "Dies.pipe(Effect.map((dies) => dies))",
    'import { Dies } from "../cannot-start/contract.ts";',
  ),
};

const Listed = Schema.fromJsonString(
  Schema.Struct({ name: Schema.String }).pipe(Schema.Array),
);

/** Run `use` with the suco command of a user who has these abilities. */
const withAbilities = <A, E>(
  files: Readonly<Record<string, string>>,
  use: (
    suco: (...args: ReadonlyArray<string>) => {
      readonly stdout: string;
      readonly stderr: string;
      readonly exitCode: number | null;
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
    return yield* use((...args) => {
      // Not with the flags in the first line of the file, as in the README.
      const { stdout, stderr, exitCode } = Bun.spawnSync(
        ["bun", MAIN, ...args],
        {
          cwd: home,
          env: { PATH: process.env["PATH"], HOME: home, SUCO_DATA: "memory" },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      return { stdout: String(stdout), stderr: String(stderr), exitCode };
    });
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise);

test(
  "an ability in the user's folder works like one of Suco",
  () =>
    withAbilities(good, (suco) =>
      Effect.gen(function* () {
        const run = suco(
          "run",
          "greet-host",
          "--input",
          '{"subject":"127.0.0.1"}',
        );
        expect(run).toMatchObject({ stderr: "", exitCode: 0 });
        expect(run.stdout).toContain('"Hello 127.0.0.1"');
        expect(suco("show", "greet-host").stdout).toContain('"ping-host"');
      }),
    ),
  30_000,
);

test(
  "a folder that does not work is left out, and the others work",
  () =>
    withAbilities({ ...good, ...bad }, (suco) =>
      Effect.gen(function* () {
        const { stdout, stderr, exitCode } = suco(
          "list",
          "made",
          "for",
          "a",
          "test",
        );
        expect(exitCode).toBe(0);
        expect(stderr).not.toContain("a-file");
        const listed = yield* Schema.decodeEffect(Listed)(stdout);
        expect(listed.map(({ name }) => name)).toEqual([
          "say-hello",
          "greet-host",
        ]);
        const reasons = {
          "bad-syntax": "Expected identifier",
          "no-ability": "must export one ability",
          "npm-package": "cannot import the package is-odd",
          "not-ours": "must export one ability",
          "other-name": "another-name",
          "write-file": "Another ability has this name",
          "cannot-start": "no luck",
          "needs-it": "uses an ability that is not available",
        };
        for (const [name, reason] of Object.entries(reasons)) {
          expect(stderr).toMatch(
            new RegExp(`${name} is left out[^\\n]*${reason}`, "u"),
          );
        }
        expect(suco("show", "write-file").stdout).toContain('"overwrite"');
      }),
    ),
  30_000,
);

test("each ability of Suco can be used in a folder", () => {
  const names = [...new Bun.Glob("*/contract.ts").scanSync(ABILITIES)].map(
    (path) => path.split("/")[0],
  );
  const text = names.map((name) => `import "suco/abilities/${name}";`).join("");
  return withAbilities(
    { ...good, "say-hello/live.ts": `${text}${good["say-hello/live.ts"]}` },
    (suco) =>
      Effect.sync(() => {
        expect(names.length).toBeGreaterThan(5);
        expect(suco("list", "say-hello")).toMatchObject({
          stdout: expect.stringContaining("say-hello"),
          stderr: "",
          exitCode: 0,
        });
      }),
  );
}, 30_000);
