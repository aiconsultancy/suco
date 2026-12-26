import { Effect, FileSystem } from "effect";
import { makeRun } from "suco/commands";
import { CONTENTS, headingsOf, pagesOf, targetOf } from "../_docs/pages.ts";
import { CheckDocs, DocsUnreadable } from "./contract.ts";
import { checkCommands, checkImports, type Found } from "./examples.ts";

/** Texts that others wrote, and what happened before. */
const NOT_OURS = /^(?:CHANGELOG\.md$|\.agents\/skills\/)/u;
const REPOSITORY = "https://github.com/aiconsultancy/suco/";
/** The abilities that the documentation and the examples can name, beside those of Suco. */
const FOLDERS = [".agents/abilities", "examples/.agents/abilities"];

const lineOf = (text: string, index: number) =>
  text.slice(0, index).split("\n").length;

/** Each block of code, and each `code` in a line. */
const CODE = /^( *)```.*?^\1```$|`[^`\n]+`/gmsu;
const blank = (text: string) => text.replaceAll(/\S/gu, " ");
/** The same text, with spaces in place of the code. */
const withoutCode = (text: string) => text.replaceAll(CODE, blank);
/** The same text, with spaces in place of all but the code. */
const onlyCode = (text: string) => {
  let end = 0;
  const parts = [...text.matchAll(CODE)].flatMap(({ index, 0: code }) => {
    const before = blank(text.slice(end, index));
    end = index + code.length;
    return [before, code];
  });
  return parts.join("");
};

/** The folders of the examples in the text, such as `~/.agents/abilities/say-hello/live.ts`. */
const shownIn = (text: string) =>
  [...text.matchAll(/\.agents\/abilities\/([a-z][a-z0-9-]*)/gu)].map(
    ([, name = ""]) => name,
  );

export const CheckDocsLive = CheckDocs.live(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const run = yield* makeRun;

    const checkLinks = Effect.fnUntraced(function* (
      file: string,
      text: string,
      texts: ReadonlyMap<string, string>,
    ) {
      const links = withoutCode(text).matchAll(
        /\]\((?<link>[^)\s]+)(?: "[^"]*")?\)/gu,
      );
      const problems = yield* Effect.forEach(
        links,
        Effect.fnUntraced(function* ({ index, groups }) {
          const address = groups?.["link"] ?? "";
          const link = address.replace(
            new RegExp(`^${REPOSITORY}(?:blob|tree)/main/`, "u"),
            "/",
          );
          if (/^[a-z]+:/u.test(link)) {
            return [];
          }
          const target = link.startsWith("#") ? file : targetOf(file, link);
          const [, id] = link.split("#");
          const nowhere = [
            { index, problem: `The link ${address} leads nowhere` },
          ];
          if (!(yield* fs.exists(target))) {
            return nowhere;
          }
          const markdown = texts.get(target);
          return id === undefined ||
            markdown === undefined ||
            headingsOf(markdown).some((heading) => heading.id === id)
            ? []
            : nowhere;
        }),
      );
      return problems.flat();
    });

    const check = Effect.gen(function* () {
      const listed = yield* run(
        "git",
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "*.md",
      );
      const files = listed
        .split("\n")
        .filter((file) => file !== "" && !NOT_OURS.test(file));
      const texts = new Map(
        yield* Effect.forEach(files, (file) =>
          fs
            .readFileString(file)
            .pipe(Effect.map((text) => [file, text] as const)),
        ),
      );
      const folders = yield* Effect.forEach(FOLDERS, (folder) =>
        fs.readDirectory(folder),
      );
      const own = new Set([
        ...folders.flat(),
        ...[...texts.values()].flatMap(shownIn),
      ]);
      const pages = new Set(
        pagesOf(texts.get(CONTENTS) ?? "").map(({ file }) => file),
      );

      const problems = yield* Effect.forEach(
        texts,
        Effect.fnUntraced(function* ([file, text]) {
          const isLost =
            file.startsWith("docs/") && file !== CONTENTS && !pages.has(file);
          const titles = headingsOf(text).filter(({ level }) => level === 1);
          const found: ReadonlyArray<Found> = [
            ...(isLost
              ? [{ index: 0, problem: `It is not in ${CONTENTS}` }]
              : []),
            ...(pages.has(file) && titles.length !== 1
              ? [{ index: 0, problem: "It does not have one title" }]
              : []),
            ...(yield* checkLinks(file, text, texts)),
            ...checkCommands(onlyCode(text), own),
            ...checkImports(text),
          ];
          return found.map(({ index, problem }) => ({
            at: `${file}:${String(lineOf(text, index))}`,
            problem,
          }));
        }),
      );
      return { files: files.length, problems: problems.flat() };
    }).pipe(
      Effect.catchTag("PlatformError", ({ message }) =>
        DocsUnreadable.make({ reason: message }),
      ),
    );

    return () => check;
  }),
);
