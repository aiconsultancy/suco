import { expect, test } from "bun:test";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, Layer, Schema } from "effect";
import { RunLog } from "suco/runs";
import { CheckComments } from "../.agents/abilities/check-comments/contract.ts";
import { CheckCommentsLive } from "../.agents/abilities/check-comments/live.ts";
import {
  git,
  withAbilities,
  write,
} from "../packages/library/tests/fixtures/own-abilities.ts";

const FOLDER = ".agents/abilities/check-comments";
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

test("no comment names something that is gone", () =>
  CheckComments.pipe(
    Effect.flatMap((check) => check({})),
    Effect.tap(({ comments, problems }) => {
      expect(problems).toEqual([]);
      expect(comments).toBeGreaterThan(500);
      return Effect.void;
    }),
    Effect.provide(
      CheckCommentsLive.layer.pipe(
        Layer.provide([RunLog.layerNoop, BunServices.layer]),
      ),
    ),
    Effect.runPromise,
  ));

const CODE = `import { here } from "./b.ts";
/** Use \`here\`, \`gone\` and \`alsoGone()\`, as in \`git push\` or \`op://a/b\`. */
const url = "https://example.com"; // At the end of a line, \`lost\` does not count.
  // The first line,
  // and \`gone.ts\` in the second, beside \`b.ts\` and \`check-comments\`.
/*
 * \`setting\` is in the settings, and \`onlyInDocs\` is not.
 */
`;

test(
  "check-comments finds the names that are only in comments",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = `${home}/project`;
        yield* write(project, {
          "a.ts": CODE,
          "b.ts": "export const here = 1;",
          "c.json": '{ "setting": 1 }',
          "README.md": "`onlyInDocs`",
        });
        cpSync(join(import.meta.dir, "..", FOLDER), join(project, FOLDER), {
          recursive: true,
        });
        git(project, "init", "-q");
        git(project, "add", "a.ts", "b.ts", "c.json", "README.md", FOLDER);
        expect(sucoIn(project, "trust", "check-comments").exitCode).toBe(0);
        const { stdout } = sucoIn(project, "run", "check-comments");
        expect(yield* decodeJson(stdout)).toEqual({
          comments: expect.any(Number),
          problems: [
            { at: "a.ts:2", names: ["gone", "alsoGone"] },
            { at: "a.ts:4", names: ["gone.ts"] },
            { at: "a.ts:6", names: ["onlyInDocs"] },
          ],
        });
      }),
    ),
  60_000,
);
