import { Effect, FileSystem } from "effect";
import { makeRun } from "suco/commands";
import { CheckComments, SourcesUnreadable } from "./contract.ts";

const SOURCE = /\.(?:ts|js)$/u;
/** Texts for people. What only they name can be gone from the code. */
const PROSE = /\.md$/u;

/** A comment that starts its line, with all its lines. */
const COMMENT = /^[ \t]*(?:\/\*[\s\S]*?\*\/|\/\/.*(?:\n[ \t]*\/\/.*)*)/gmu;
/** A name of code, and not an example such as `git push` or `op://…`. */
const NAME = /`([A-Za-z_][\w./-]*)(?:\(\))?`/gu;

interface Comment {
  readonly line: number;
  readonly names: ReadonlyArray<string>;
}

const commentsIn = (text: string): ReadonlyArray<Comment> =>
  [...text.matchAll(COMMENT)].map(({ index, 0: comment }) => ({
    line: text.slice(0, index).split("\n").length,
    names: [...comment.matchAll(NAME)].map(([, name = ""]) => name),
  }));

export const CheckCommentsLive = CheckComments.live(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const run = yield* makeRun;

    const check = Effect.gen(function* () {
      const listed = yield* run("git", "ls-files");
      const files = listed.split("\n").filter(Boolean);
      const sources = yield* Effect.forEach(
        files.filter((file) => SOURCE.test(file)),
        (file) =>
          fs.readFileString(file).pipe(Effect.map((text) => ({ file, text }))),
      );
      const others = yield* Effect.forEach(
        files.filter((file) => /\.(?:json|jsonc|toml|ya?ml|sh)$/u.test(file)),
        (file) => fs.readFileString(file),
      );
      const code = [
        ...files.filter(
          (file) => !PROSE.test(file) || file.endsWith("AGENTS.md"),
        ),
        ...sources.map(({ text }) => text.replaceAll(COMMENT, "")),
        ...others,
      ].join("\n");

      const comments = sources.flatMap(({ file, text }) =>
        commentsIn(text).map(({ line, names }) => ({
          at: `${file}:${String(line)}`,
          names: names.filter((name) => !code.includes(name)),
        })),
      );
      return {
        comments: comments.length,
        problems: comments.filter(({ names }) => names.length > 0),
      };
    }).pipe(
      Effect.catchTag("PlatformError", ({ message }) =>
        SourcesUnreadable.make({ reason: message }),
      ),
    );

    return () => check;
  }),
);
