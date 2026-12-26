import { Effect, FileSystem } from "effect";
import { makeRun } from "suco/commands";
import { CheckComments, SourcesUnreadable } from "./contract.ts";

const SOURCE = /\.(?:ts|js)$/u;
/** Texts for people, and files that are not text. */
const NOT_CODE = /\.(?:md|lock|svg|woff2|txt)$/u;

/**
 * The parts of a source file in which `//` or a quote can mean something else: a template, a text,
 * a comment and a regular expression. A template can have a small one in it.
 */
const PART =
  /`(?:[^`\\$]|\\.|\$(?!\{)|\$\{(?:[^{}`]|`(?:[^`\\]|\\.)*`|\{[^{}]*\})*\})*`|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\/.*|\/\*[\s\S]*?\*\/|(?<=(?:[=(,:[!&|?{};]|=>)\s*|return )\/(?![/*])(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/gu;
const isComment = (part: string) =>
  part.startsWith("//") || part.startsWith("/*");

/** A name of code, and not an example such as `git push` or `op://…`. */
const NAME = /`([A-Za-z_$@.][\w$@./-]*)(?:\(\))?`/gu;

interface Comment {
  readonly line: number;
  readonly names: ReadonlyArray<string>;
}

const commentsIn = (text: string): ReadonlyArray<Comment> =>
  [...text.matchAll(PART)]
    .filter(([part]) => isComment(part))
    .map(({ index, 0: comment }) => ({
      line: text.slice(0, index).split("\n").length,
      names: [
        ...new Set([...comment.matchAll(NAME)].map(([, name = ""]) => name)),
      ],
    }));

const withoutComments = (text: string) =>
  text.replaceAll(PART, (part) => (isComment(part) ? "" : part));

/** Whether the code has this name, and not only a longer one that it is a part of. */
const has = (code: string, name: string) =>
  new RegExp(
    `(?<![\\w$-])${name.replaceAll(/[$.]/gu, String.raw`\$&`)}(?![\\w$-])`,
    "u",
  ).test(code);

export const CheckCommentsImplementation = CheckComments.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const run = yield* makeRun;

    const check = Effect.gen(function* () {
      const listed = yield* run("git", "ls-files");
      const files = listed.split("\n").filter(Boolean);
      const texts = yield* Effect.forEach(
        files.filter((file) => !NOT_CODE.test(file)),
        (file) =>
          fs.readFileString(file).pipe(Effect.map((text) => ({ file, text }))),
        { concurrency: 16 },
      );
      const code = [
        ...files,
        ...texts.map(({ file, text }) =>
          SOURCE.test(file) ? withoutComments(text) : text,
        ),
      ].join("\n");

      const comments = texts
        .filter(({ file }) => SOURCE.test(file))
        .flatMap(({ file, text }) =>
          commentsIn(text).map(({ line, names }) => ({
            at: `${file}:${String(line)}`,
            names: names.filter((name) => !has(code, name)),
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
