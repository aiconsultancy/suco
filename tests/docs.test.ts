import { expect, test } from "bun:test";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, Layer, Schema } from "effect";
import { RunLog } from "suco/runs";
import { AREAS } from "../.agents/abilities/_docs/areas.ts";
import { CheckDocs } from "../.agents/abilities/check-docs/contract.ts";
import { CheckDocsImplementation } from "../.agents/abilities/check-docs/run.ts";
import { modulesOfProviders } from "../packages/cli/src/providers.ts";
import {
  git,
  withAbilities,
  write,
} from "../packages/library/tests/fixtures/own-abilities.ts";
import { here } from "./fixtures/run.ts";

const ROOT = join(import.meta.dir, "..");
const MAIN = join(ROOT, "packages/cli/src/main.ts");
/** The variables that `withAbilities` gives to a command in its home folder. */
const envAt = (home: string) => ({
  HOME: home,
  XDG_CONFIG_HOME: `${home}/.config`,
  XDG_STATE_HOME: `${home}/.local/state`,
  TMPDIR: home,
  GIT_DIR: `${home}/project/.git`,
  GIT_INDEX_FILE: `${home}/project/.git/index`,
  GIT_COMMON_DIR: `${home}/project/.git`,
  GIT_OBJECT_DIRECTORY: `${home}/project/.git/objects`,
});

const checkDocs = CheckDocs.pipe(
  Effect.flatMap((check) => check({})),
  Effect.provide(
    CheckDocsImplementation.layer.pipe(
      Layer.provide([RunLog.layerNoop, BunServices.layer]),
    ),
  ),
);

test("the documentation has no wrong link, command, input or import", async () => {
  const { files, problems } = await Effect.runPromise(checkDocs);
  expect(problems).toEqual([]);
  expect(files).toBeGreaterThan(30);
});

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

const PAGE = `# A & B

[a](gone.md) [b](b.md#gone) [c](#gone) [d](https://github.com/aiconsultancy/suco/blob/main/gone.ts)
[e](b.md#my-part) [f](#a--b) [g](https://example.com/gone) \`[h](gone.md)\` [i](../lib) [j](#a-b)
Say suco nothing, and use \`suco\` with \`suco/files\`, \`suco show <name>\` or \`suco wrong\`.

\`\`\`sh
suco gone
suco run gone-ability
suco run ping-host --input '{"hots":"a"}'
suco run ping-host --trace a --input \\
  '{"host":"a b"}'
suco run ping-host --input - <<'JSON'
{ "host": 1 }
JSON
suco run ping-host --input '{"host":"example.com","_suco":{"trace":"a"}}' --trace a
suco run laranja/say-hello --input '{"anything":1}'
suco trust my-own to-add gone-own && suco list gone   # suco then stops
suco code 'return tools["gone-tool"]({}), tools["ping-host"]({ host: "a" })'
suco run PingHost; echo "install suco now"   # suco now stops
suco code "return tools['_docs']({})"
\`\`\`

\`\`\`text
Install suco for me.
\`\`\`

\`\`\`ts
import { Ability, Gone } from "suco";
import { PingHost } from "@aiconsultancy/suco/hosts";
import { type Lost } from "suco/files";
import { All } from "suco/gone";
import { RunLog } from "suco/runs";
\`\`\`

1. In a list:

   \`\`\`sh
   suco run ping-host --input - <<'END'
   { "host": 2 }
   END
   \`\`\`

# Another title
`;

test(
  "check-docs finds each mistake, with its line",
  () =>
    withAbilities({}, (_suco, home, _start, _sucoIn) =>
      Effect.gen(function* () {
        // The test sets `GIT_DIR` to the one of this folder, as a hook of Git does.
        const project = `${home}/project`;
        yield* write(project, {
          "docs/README.md": "# Docs\n\n## Start\n\n- [A](a.md): All.\n",
          "docs/a.md": PAGE,
          "docs/b.md": "# B\n\n## My part\n\n# Two\n",
          "lib/a.ts": "",
          "package.json":
            '{ "exports": { ".": "", "./hosts": "", "./files": "", "./runs": "" } }',
          ".agents/abilities/my-own/contract.ts": "",
          "examples/.agents/abilities/other/contract.ts": "",
          "abilities/hosts/to-add/contract.ts": "",
          "CHANGELOG.md": "[a](gone.md)",
        });
        for (const name of ["_docs", "check-docs"]) {
          cpSync(
            join(ROOT, ".agents/abilities", name),
            join(project, ".agents/abilities", name),
            { recursive: true },
          );
        }
        git(project, "init", "-q");
        const inProject = (...args: ReadonlyArray<string>) =>
          Effect.promise(() =>
            here(args, { folder: project, env: envAt(home) }),
          );
        expect((yield* inProject("trust", "check-docs")).exitCode).toBe(0);
        const { stdout } = yield* inProject("run", "check-docs");
        expect(yield* decodeJson(stdout)).toEqual({
          files: 3,
          problems: [
            ...[
              [1, "It does not have one title"],
              [3, "The link gone.md leads nowhere"],
              [3, "The link b.md#gone leads nowhere"],
              [3, "The link #gone leads nowhere"],
              [
                3,
                "The link https://github.com/aiconsultancy/suco/blob/main/gone.ts leads nowhere",
              ],
              [4, "The link #a-b leads nowhere"],
              [5, "There is no command suco wrong"],
              [8, "There is no command suco gone"],
              [9, "There is no ability gone-ability"],
              [10, expect.stringMatching(/^ping-host refuses this: .*hots/su)],
              [11, expect.stringMatching(/^ping-host refuses this: /u)],
              [13, expect.stringMatching(/^ping-host refuses this: /u)],
              [18, "There is no ability gone-own"],
              [20, "There is no ability PingHost"],
              [19, "There is no ability gone-tool"],
              [21, "There is no ability _docs"],
              [29, "suco does not export Gone"],
              [32, "There is no suco/gone"],
              [39, expect.stringMatching(/^ping-host refuses this: /u)],
            ].map(([line, problem]) => ({
              at: `docs/a.md:${String(line)}`,
              problem,
            })),
            { at: "docs/b.md:1", problem: "It is not in docs/README.md" },
          ],
        });
      }),
    ),
  60_000,
);

/** The files that a page shows, by their path in the home folder. */
const shownIn = (page: string) =>
  Effect.promise(() => Bun.file(join(ROOT, "docs", page)).text()).pipe(
    Effect.map((text) =>
      Object.fromEntries(
        [
          ...text.matchAll(
            /^```\w+\n(?:\/\/|#) ~\/\.agents\/abilities\/(\S+)\n(.*?)^```$/gmsu,
          ),
        ].map(([, name = "", code = ""]) => [name, code]),
      ),
    ),
  );

test(
  "the abilities in the documentation work as it says",
  () =>
    Effect.gen(function* () {
      const files = {
        ...(yield* shownIn("write.md")),
        ...(yield* shownIn("workflows.md")),
      };
      expect(Object.keys(files)).toHaveLength(5);
      yield* Effect.promise(() =>
        withAbilities(files, (_suco, home) =>
          Effect.gen(function* () {
            const run = (
              name: string,
              input: Readonly<Record<string, unknown>>,
            ) => {
              const args = ["run", name, "--input", JSON.stringify(input)];
              return Effect.gen(function* () {
                const { stdout, stderr } = yield* Effect.promise(() =>
                  here(args, { folder: home, env: envAt(home) }),
                );
                expect(stderr).toBe("");
                return yield* decodeJson(stdout);
              });
            };
            const hosts = { one: "127.0.0.1", other: "gone.invalid" };
            expect(yield* run("say-hello", { name: "you" })).toEqual({
              text: "Hello you",
            });
            expect(yield* run("compare-hosts", hosts)).toEqual({ same: false });
            expect(
              yield* run("find-down-hosts", { hosts: Object.values(hosts) }),
            ).toEqual({ down: ["gone.invalid does not answer"] });
          }),
        ),
      );
    }).pipe(Effect.runPromise),
  60_000,
);

test("check-docs knows each area of Suco", () => {
  expect(Object.keys(AREAS).toSorted()).toEqual(
    Object.keys(modulesOfProviders).toSorted(),
  );
});

test("the page of the commands has each command and flag, and no other", async () => {
  const help = (...args: ReadonlyArray<string>) => {
    const { stdout } = Bun.spawnSync(
      [process.execPath, MAIN, ...args, "--help"],
      { env: { PATH: process.env["PATH"], SUCO_DATA: "memory" } },
    );
    return String(stdout);
  };
  /** The flags in a part of the help, such as `FLAGS`. */
  const flagsIn = (text: string, part: string) => {
    const [, flags = ""] = text.split(`\n${part}\n`);
    const [list = ""] = flags.split("\n\n");
    return [...list.matchAll(/^ {2}--([a-z-]+)/gmu)].map(
      ([, flag = ""]) => flag,
    );
  };
  const helpHere = async (...args: ReadonlyArray<string>) => {
    const { stdout } = await here([...args, "--help"], {
      folder: ROOT,
      env: { HOME: undefined },
    });
    return stdout;
  };
  const page = await Bun.file(join(ROOT, "docs/commands.md")).text();
  const [commands = "", ofOne = "", ofAll = ""] = page.split(/^## Flags.*$/mu);

  const start = help();
  const [, list = ""] = start.split("SUBCOMMANDS\n");
  const names = [...list.matchAll(/^ {2}([a-z]+) /gmu)].map(([, a = ""]) => a);
  const inTable = commands.matchAll(/^\| `suco ([a-z]+)/gmu);
  expect([...inTable].map(([, name]) => name)).toEqual(names);

  const rows = ofOne.split("\n").flatMap((row) => {
    const [, flag] = /`--([a-z-]+)/u.exec(row) ?? [];
    return flag === undefined
      ? []
      : [...row.matchAll(/`suco ([a-z]+)`/gu)].map(
          ([, name = ""]) => `${name} ${flag}`,
        );
  });
  const oneCommand = await Promise.all(
    names.map(async (name) => ({
      name,
      flags: flagsIn(await helpHere(name), "FLAGS"),
    })),
  );
  expect(rows.toSorted()).toEqual(
    oneCommand
      .flatMap(({ name, flags }) => flags.map((flag) => `${name} ${flag}`))
      .toSorted(),
  );
  const global = [...ofAll.matchAll(/^\| `--([a-z-]+)/gmu)];
  expect(global.map(([, flag = ""]) => flag).toSorted()).toEqual(
    flagsIn(start, "GLOBAL FLAGS").toSorted(),
  );
}, 60_000);
