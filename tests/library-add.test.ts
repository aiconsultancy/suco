import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { dirname } from "node:path";
import { Effect, Schema } from "effect";
import {
  contract,
  HELLO,
  live,
  withAbilities,
} from "./fixtures/own-abilities.ts";

const sayHello = {
  "say-hello/contract.ts": contract("SayHello", "say-hello"),
  "say-hello/live.ts": live("SayHello", HELLO),
};
const FROM_SAY_HELLO = 'import { SayHello } from "../say-hello/contract.ts";';
const greet = {
  "greet/contract.ts": contract(
    "Greet",
    "greet",
    "uses: [SayHello],",
    FROM_SAY_HELLO,
  ),
  "greet/live.ts": live(
    "Greet",
    "SayHello.pipe(Effect.map((sayHello) => sayHello))",
    FROM_SAY_HELLO,
  ),
};

const Added = Schema.fromJsonString(
  Schema.Struct({
    repository: Schema.String,
    commit: Schema.String,
    abilities: Schema.Array(Schema.String),
  }),
);
const Refused = Schema.fromJsonString(
  Schema.TaggedStruct("AbilitiesNotAdded", {
    repository: Schema.String,
    reason: Schema.String,
  }),
);

type Files = Readonly<Record<string, string>>;

const write = (folder: string, files: Files) =>
  Effect.forEach(Object.entries(files), ([path, text]) =>
    Effect.promise(() => Bun.write(`${folder}/${path}`, text)),
  );

const git = (folder: string, ...args: ReadonlyArray<string>) => {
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
    { cwd: folder, env: { PATH: process.env["PATH"] } },
  );
  expect({ stderr: String(stderr), exitCode }).toEqual({
    stderr: "",
    exitCode: 0,
  });
  return String(stdout).trim();
};

/** Commit `files` in the repository `folder`, and get the hash. */
const commit = Effect.fnUntraced(function* (folder: string, files: Files) {
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "--quiet");
  yield* write(folder, files);
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--message=test");
  return git(folder, "rev-parse", "HEAD");
});

const inFolder = (folder: string, files: Files): Files =>
  Object.fromEntries(
    Object.entries(files).map(([path, text]) => [`${folder}/${path}`, text]),
  );

test(
  "suco add copies an ability and those it uses, and updates them",
  () =>
    withAbilities({}, (suco, home) =>
      Effect.gen(function* () {
        const other = { "other/contract.ts": "", "other/live.ts": "" };
        const first = yield* commit(
          `${home}/shared`,
          inFolder("abilities", { ...sayHello, ...greet, ...other }),
        );
        const added = suco("add", "./shared", "greet");
        expect(added).toMatchObject({ stderr: "", exitCode: 0 });
        expect(yield* Schema.decodeEffect(Added)(added.stdout)).toEqual({
          repository: `${home}/shared`,
          commit: first,
          abilities: ["greet", "say-hello"],
        });
        const run = () => suco("run", "greet", "--input", '{"subject":"you"}');
        expect(run().stdout).toContain('"Hello you"');

        yield* commit(
          `${home}/shared`,
          inFolder("abilities", {
            "say-hello/live.ts": live("SayHello", HELLO.replace("Hello", "Hi")),
          }),
        );
        // The first commit is still there, and `add` again gets the new one.
        expect(suco("add", `./shared#${first}`, "greet").exitCode).toBe(0);
        expect(run().stdout).toContain('"Hello you"');
        expect(suco("add", "./shared", "greet").exitCode).toBe(0);
        expect(run()).toMatchObject({
          stdout: expect.stringContaining('"Hi you"'),
          stderr: "",
        });

        // In a hook, the environment names the repository of the user.
        expect(existsSync(`${home}/project`)).toBe(false);
      }),
    ),
  60_000,
);

test(
  "suco add does not replace what the user has",
  () =>
    withAbilities({ ...sayHello }, (suco, home) =>
      Effect.gen(function* () {
        const own = `${home}/.agents/abilities/say-hello`;
        const refusal = (source: string) => {
          const { stdout, stderr, exitCode } = suco("add", source);
          expect({ stdout, exitCode }).toEqual({ stdout: "", exitCode: 1 });
          return Schema.decodeEffect(Refused)(stderr).pipe(
            Effect.map(({ reason }) => reason),
          );
        };
        yield* commit(`${home}/one`, sayHello);
        yield* commit(`${home}/two`, sayHello);

        expect(yield* refusal("./one")).toBe(
          `You have your own ability in ${own}`,
        );

        rmSync(own, { recursive: true });
        expect(suco("add", "./one").exitCode).toBe(0);
        expect(yield* refusal("./two")).toContain(`from ${home}/one`);

        yield* write(own, { "notes.md": "Mine." });
        expect(yield* refusal("./one")).toContain(`You changed ${own}`);
        expect(existsSync(`${own}/notes.md`)).toBe(true);

        rmSync(`${own}/notes.md`);
        renameSync(own, `${home}/elsewhere`);
        symlinkSync(`${home}/elsewhere`, own);
        expect(yield* refusal("./one")).toContain("your own ability");
        expect(readlinkSync(own)).toBe(`${home}/elsewhere`);
      }),
    ),
  60_000,
);

const importing = (specifier: string): Files => ({
  ...sayHello,
  "say-hello/more/deep.ts": `export * from "${specifier}";`,
});

test(
  "suco add refuses what cannot work, and adds nothing",
  () =>
    withAbilities({}, (suco, home) =>
      Effect.gen(function* () {
        const cases: ReadonlyArray<readonly [Files, string]> = [
          [{ "README.md": "Nothing." }, "no abilities"],
          [importing("is-odd"), "imports is-odd"],
          [importing("effect/ai"), "imports effect/ai"],
          [{ ...sayHello, "say-hello/a.mjs": 'import "is-odd"' }, "is-odd"],
          [importing("/etc/passwd"), "imports /etc/passwd"],
          [importing("../../../secret.ts"), "not in the folder of an ability"],
          [
            importing("../../shared/text.ts"),
            "not in the folder of an ability",
          ],
          [
            { ...sayHello, "say-hello/a.ts": "const = 1" },
            "a.ts is not correct",
          ],
          [
            { "ping-host/contract.ts": "", "ping-host/live.ts": "" },
            "Suco has its own ability ping-host",
          ],
        ];
        for (const [index, [files, reason]] of cases.entries()) {
          yield* commit(`${home}/${index}`, files);
          const { stderr } = suco("add", `./${index}`);
          expect(
            (yield* Schema.decodeEffect(Refused)(stderr)).reason,
          ).toContain(reason);
        }
        const others = {
          "./0#no-such-branch": "no-such-branch",
          "./1 is-odd": "It has say-hello",
          "https://me:hunter2@localhost/x.git": "has a secret. Use",
          "https://hunter2@localhost/x.git": "has a secret. Use",
          "https://localhost/x.git?token=hunter2": "has a secret. Use",
          "./1#main:refs/heads/x": "Use owner/repo",
          "": "Use owner/repo",
          "ext::touch% ran": "not allowed",
          "--upload-pack=touch ran;": "AbilitiesNotAdded",
        };
        for (const [args, reason] of Object.entries(others)) {
          const { stderr } = suco("add", "--", ...args.split(" "));
          expect(stderr).toContain(reason);
          expect(stderr).not.toContain("hunter2");
        }
        expect(existsSync(`${home}/ran`)).toBe(false);
        expect(existsSync(`${home}/.agents/abilities`)).toBe(false);
      }),
    ),
  60_000,
);

test(
  "suco add does not follow a link in the repository",
  () =>
    withAbilities({}, (suco, home) =>
      Effect.gen(function* () {
        yield* write(home, { "private.txt": "A secret." });
        const link = `${home}/shared/say-hello/link.txt`;
        mkdirSync(dirname(link), { recursive: true });
        symlinkSync(`${home}/private.txt`, link);
        yield* commit(`${home}/shared`, sayHello);

        expect(suco("add", "./shared").exitCode).toBe(0);
        const copy = Bun.file(`${home}/.agents/abilities/say-hello/link.txt`);
        expect(yield* Effect.promise(() => copy.text())).toBe(
          `${home}/private.txt`,
        );
      }),
    ),
  60_000,
);

test(
  "two suco add at once do not replace each other's ability",
  () =>
    withAbilities({}, (_, home, start) =>
      Effect.gen(function* () {
        yield* commit(`${home}/one`, sayHello);
        yield* commit(`${home}/two`, sayHello);
        const codes = yield* Effect.forEach(
          [start("add", "./one"), start("add", "./two")],
          ({ exited }) => Effect.promise(() => exited),
        );
        expect(codes.toSorted((a, b) => a - b)).toEqual([0, 1]);
      }),
    ),
  60_000,
);

test(
  "suco add does not run a filter of the user for the repository",
  () =>
    withAbilities({}, (suco, home) =>
      Effect.gen(function* () {
        yield* write(home, {
          ".gitconfig": `[filter "x"]\n  smudge = "touch ${home}/ran; cat"\n`,
        });
        yield* commit(`${home}/shared`, {
          ...sayHello,
          ".gitattributes": "*.ts filter=x\n",
        });
        expect(suco("add", "./shared").exitCode).toBe(0);
        expect(existsSync(`${home}/ran`)).toBe(false);
      }),
    ),
  60_000,
);
