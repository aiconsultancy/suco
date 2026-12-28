import { expect, test } from "bun:test";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, Layer, Schema } from "effect";
import { RunLog } from "suco/runs";
import { CheckComments } from "../.agents/abilities/check-comments/contract.ts";
import { CheckCommentsImplementation } from "../.agents/abilities/check-comments/run.ts";
import {
  git,
  withAbilities,
  write,
} from "../packages/library/tests/fixtures/own-abilities.ts";
import { here } from "./fixtures/run.ts";

const FOLDER = ".agents/abilities/check-comments";
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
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

test("no comment names something that is gone", () =>
  CheckComments.pipe(
    Effect.flatMap((check) => check({})),
    Effect.tap(({ comments, problems }) => {
      expect(problems).toEqual([]);
      expect(comments).toBeGreaterThan(500);
      return Effect.void;
    }),
    Effect.provide(
      CheckCommentsImplementation.layer.pipe(
        Layer.provide([RunLog.layerNoop, BunServices.layer]),
      ),
    ),
    Effect.runPromise,
  ));

const CODE = `import { here, hereToo } from "./b.ts";
/** Use \`here\`, \`gone\` and \`alsoGone()\`, as in \`git push\` or \`op://a/b\`. */
const url = "https://example.com/\`text\`"; // At the end, \`last\` and \`last\` count once.
  // The first line,
  // and \`gone.ts\`.
const template = \`
// This is \${here ? \`a\` : 1} text, and not a \`comment\`.
\`;
const quote = /["'\`]/u.test(url); // \`here\`
const isWeb = (text) => /^\\/\\/[\`]/u.test(text); // \`web\`
/*
 * \`setting\` and \`Makefile\` are there, and \`onlyInDocs\` is not. Neither are \`her\`, \`$from\` and
 * \`.gone\`, but \`target\` and \`b.ts\` are.
 */
`;

test(
  "check-comments finds the names that are only in comments",
  () =>
    withAbilities({}, (_suco, home, _start, _sucoIn) =>
      Effect.gen(function* () {
        const project = `${home}/project`;
        yield* write(project, {
          "a.ts": CODE,
          "b.ts": "export const here = 1;",
          "c.json": '{ "setting": 1 }',
          "README.md": "`onlyInDocs`",
          Makefile: "target:",
        });
        cpSync(join(import.meta.dir, "..", FOLDER), join(project, FOLDER), {
          recursive: true,
        });
        git(project, "init", "-q");
        git(
          project,
          "add",
          "a.ts",
          "b.ts",
          "c.json",
          "README.md",
          "Makefile",
          FOLDER,
        );
        const inProject = (...args: ReadonlyArray<string>) =>
          Effect.promise(() =>
            here(args, { folder: project, env: envAt(home) }),
          );
        expect((yield* inProject("trust", "check-comments")).exitCode).toBe(0);
        const { stdout } = yield* inProject("run", "check-comments");
        expect(yield* decodeJson(stdout)).toEqual({
          comments: expect.any(Number),
          problems: [
            { at: "a.ts:2", names: ["gone", "alsoGone"] },
            { at: "a.ts:3", names: ["last"] },
            { at: "a.ts:5", names: ["gone.ts"] },
            { at: "a.ts:10", names: ["web"] },
            { at: "a.ts:11", names: ["onlyInDocs", "her", "$from", ".gone"] },
          ],
        });
      }),
    ),
  60_000,
);
