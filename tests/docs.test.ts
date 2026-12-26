import { expect, test } from "bun:test";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, Layer, Schema } from "effect";
import { RunLog } from "suco/runs";
import { CheckDocs } from "../.agents/abilities/check-docs/contract.ts";
import { CheckDocsLive } from "../.agents/abilities/check-docs/live.ts";
import {
  git,
  withAbilities,
  write,
} from "../packages/library/tests/fixtures/own-abilities.ts";

const ROOT = join(import.meta.dir, "..");
const MAIN = join(ROOT, "packages/cli/src/main.ts");

const checkDocs = CheckDocs.pipe(
  Effect.flatMap((check) => check({})),
  Effect.provide(
    CheckDocsLive.layer.pipe(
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

const PAGE = `# A

[a](gone.md) [b](b.md#gone) [c](#gone) [d](https://github.com/aiconsultancy/suco/blob/main/gone.ts)
[e](b.md#my-part) [f](#a) [g](https://example.com/gone) \`[h](gone.md)\` [i](../lib)
Say suco nothing.

\`\`\`sh
suco gone
suco run gone-ability
suco run ping-host --input '{"hots":"a"}'
suco run ping-host --input \\
  '{"host":"a b"}'
suco run ping-host --input - <<'JSON'
{ "host": 1 }
JSON
suco run ping-host --input '{"host":"example.com"}' --trace a
suco run laranja/say-hello --input '{"anything":1}'
suco trust my-own && suco list gone
suco code 'return tools["gone-tool"]({}), tools["ping-host"]({ host: "a" })'
\`\`\`

\`\`\`ts
import { Ability, Gone } from "suco";
import { PingHost } from "@aiconsultancy/suco/hosts";
import { type Lost } from "suco/files";
import { All } from "suco/gone";
\`\`\`

# Another title
`;

test(
  "check-docs finds each mistake, with its line",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        // The test sets `GIT_DIR` to the one of this folder, as a hook of Git does.
        const project = `${home}/project`;
        yield* write(project, {
          "docs/README.md": "# Docs\n\n## Start\n\n- [A](a.md): All.\n",
          "docs/a.md": PAGE,
          "docs/b.md": "# B\n\n## My part\n\n# Two\n",
          "lib/a.ts": "",
          ".agents/abilities/my-own/contract.ts": "",
          "examples/.agents/abilities/other/contract.ts": "",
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
        expect(sucoIn(project, "trust", "check-docs").exitCode).toBe(0);
        const { stdout } = sucoIn(project, "run", "check-docs");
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
              [8, "There is no command suco gone"],
              [9, "There is no ability gone-ability"],
              [10, expect.stringMatching(/^ping-host refuses this: .*hots/su)],
              [11, expect.stringMatching(/^ping-host refuses this: /u)],
              [13, expect.stringMatching(/^ping-host refuses this: /u)],
              [19, "There is no ability gone-tool"],
              [23, "suco does not export Gone"],
              [26, "There is no suco/gone"],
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
        withAbilities(files, (suco) =>
          Effect.gen(function* () {
            const run = (
              name: string,
              input: Readonly<Record<string, unknown>>,
            ) => {
              const { stdout, stderr } = suco(
                "run",
                name,
                "--input",
                JSON.stringify(input),
              );
              expect(stderr).toBe("");
              return decodeJson(stdout);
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

test("the page of the commands has each command, and no other", async () => {
  const { stdout } = Bun.spawnSync([process.execPath, MAIN, "--help"]);
  const [, list = ""] = String(stdout).split("SUBCOMMANDS\n");
  const commands = [...list.matchAll(/^ {2}([a-z]+) /gmu)].map(([, a]) => a);
  const page = await Bun.file(join(ROOT, "docs/commands.md")).text();
  const [table = ""] = page.split("## Flags");
  expect(
    [...table.matchAll(/^\| `suco ([a-z]+)/gmu)].map(([, a]) => a),
  ).toEqual(commands);
}, 30_000);
