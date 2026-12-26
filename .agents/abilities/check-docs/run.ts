import { Effect, FileSystem, Schema } from "effect";
import { makeRun } from "suco/commands";
import { CONTENTS, headingsOf, pagesOf, targetOf } from "../_docs/pages.ts";
import { codeIn, withoutCode } from "./code.ts";
import { CheckDocs, DocsUnreadable } from "./contract.ts";
import { checkCommands, checkImports, type Found } from "./examples.ts";

/** Texts that others wrote, and what happened before. */
const NOT_OURS = /^(?:CHANGELOG\.md$|\.agents\/skills\/)/u;
const REPOSITORY = "https://github.com/aiconsultancy/suco/";
/** The abilities that the documentation can name, beside those of Suco. */
const FOLDERS = [".agents/abilities", "examples/.agents/abilities"];
/** It has a folder for each name that `suco add` takes, and that has abilities. */
const TO_ADD = "abilities";
const AT_ONCE = { concurrency: 16 };

const Manifest = Schema.fromJsonString(
  Schema.Struct({ exports: Schema.Record(Schema.String, Schema.String) }),
);

const lineOf = (text: string, index: number) =>
  text.slice(0, index).split("\n").length;

/** The abilities whose files an example shows, as in `// ~/.agents/abilities/a/run.ts`. */
const shownIn = (text: string) =>
  codeIn(text).flatMap(({ text: code }) => {
    const [, name] =
      /^(?:\/\/|#) ~\/\.agents\/abilities\/([a-z][a-z0-9-]*)\//u.exec(code) ??
      [];
    return name === undefined ? [] : [name];
  });

export const CheckDocsImplementation = CheckDocs.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const run = yield* makeRun;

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
        yield* Effect.forEach(
          files,
          (file) =>
            fs
              .readFileString(file)
              .pipe(Effect.map((text) => [file, text] as const)),
          AT_ONCE,
        ),
      );
      const headings = new Map(
        [...texts].map(([file, text]) => [file, headingsOf(text)]),
      );
      const { exports } = yield* fs
        .readFileString("package.json")
        .pipe(Effect.flatMap(Schema.decodeEffect(Manifest)));
      const modules = new Set(
        Object.keys(exports).map((name) => name.replace(/^\./u, "suco")),
      );
      const toAdd = yield* fs.readDirectory(TO_ADD);
      const places = [...FOLDERS, ...toAdd.map((name) => `${TO_ADD}/${name}`)];
      const folders = yield* Effect.forEach(places, (folder) =>
        fs.readDirectory(folder),
      );
      const own = new Set([
        // A folder such as `_docs` has the code that abilities share.
        ...folders.flat().filter((name) => !name.startsWith("_")),
        ...[...texts.values()].flatMap(shownIn),
      ]);
      const pages = new Set(
        pagesOf(texts.get(CONTENTS) ?? "").map(({ file }) => file),
      );

      const isThere = Effect.fnUntraced(function* (file: string, link: string) {
        const target = link.startsWith("#") ? file : targetOf(file, link);
        const [, id] = link.split("#");
        const known = headings.get(target);
        return id === undefined || known === undefined
          ? yield* fs.exists(target)
          : known.some((heading) => heading.id === id);
      });
      const checkLinks = (file: string, text: string) =>
        Effect.forEach(
          withoutCode(text).matchAll(/\]\((?<link>[^)\s]+)(?: "[^"]*")?\)/gu),
          Effect.fnUntraced(function* ({ index, groups }) {
            const address = groups?.["link"] ?? "";
            const link = address.replace(
              new RegExp(`^${REPOSITORY}(?:blob|tree)/main/`, "u"),
              "/",
            );
            return /^[a-z]+:/u.test(link) || (yield* isThere(file, link))
              ? []
              : [{ index, problem: `The link ${address} leads nowhere` }];
          }),
        ).pipe(Effect.map((problems) => problems.flat()));

      const problems = yield* Effect.forEach(
        texts,
        Effect.fnUntraced(function* ([file, text]) {
          const isLost =
            file.startsWith("docs/") && file !== CONTENTS && !pages.has(file);
          const titles = headings.get(file)?.filter(({ level }) => level === 1);
          const inCode = codeIn(text).flatMap((code) =>
            [...checkCommands(code, own), ...checkImports(code, modules)].map(
              ({ index, problem }) => ({ index: code.index + index, problem }),
            ),
          );
          const found: ReadonlyArray<Found> = [
            ...(isLost
              ? [{ index: 0, problem: `It is not in ${CONTENTS}` }]
              : []),
            ...(pages.has(file) && titles?.length !== 1
              ? [{ index: 0, problem: "It does not have one title" }]
              : []),
            ...(yield* checkLinks(file, text)),
            ...inCode,
          ];
          return found.map(({ index, problem }) => ({
            at: `${file}:${String(lineOf(text, index))}`,
            problem,
          }));
        }),
        AT_ONCE,
      );
      return { files: files.length, problems: problems.flat() };
    }).pipe(
      Effect.catchTag(["PlatformError", "SchemaError"], ({ message }) =>
        DocsUnreadable.make({ reason: message }),
      ),
    );

    return () => check;
  }),
);
