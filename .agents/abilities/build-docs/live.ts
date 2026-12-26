import { Effect, FileSystem, Path, Schema } from "effect";
import { escape } from "../_docs/html.ts";
import { CONTENTS, type Page, pagesOf } from "../_docs/pages.ts";
import { catalogueOf, makeReadCatalogue } from "./catalogue.ts";
import { BuildDocs, DocsNotBuilt } from "./contract.ts";
import {
  addressOf,
  beside,
  contentOf,
  listOfPages,
  listOfParts,
  partsOf,
  withHelp,
} from "./page.ts";

const THEME = "docs/theme";
const TEMPLATE = "page.html";
const TARGET = "dist/docs";
const LIST =
  /<!-- The website has the list here\. -->.*<!-- The end of what the website replaces\. -->/su;
const CHANGE = "https://github.com/aiconsultancy/suco/edit/main/";

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.Literal("suco"),
    version: Schema.String,
  }),
);
const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

const HOME = {
  file: CONTENTS,
  title: "Documentation",
  about: "How to install Suco, use its abilities, and write your own.",
  section: "",
};

export const BuildDocsLive = BuildDocs.live(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const readCatalogue = yield* makeReadCatalogue;

    const build = Effect.gen(function* () {
      const { version } = yield* fs
        .readFileString("package.json")
        .pipe(Effect.flatMap(Schema.decodeEffect(Manifest)));
      const template = yield* fs.readFileString(paths.join(THEME, TEMPLATE));
      const listed = pagesOf(yield* fs.readFileString(CONTENTS));
      const pages = [HOME, ...listed];
      const files = new Set(pages.map(({ file }) => file));
      const list = catalogueOf(yield* readCatalogue());

      const built = yield* Effect.forEach(
        pages,
        Effect.fnUntraced(function* (page: Page) {
          const markdown = yield* fs.readFileString(page.file);
          const content = contentOf(page.file, markdown, files).replace(
            LIST,
            () => list,
          );
          const parts = partsOf(page, content);
          const holes: Readonly<Record<string, string>> = {
            title: escape(page.title),
            about: escape(page.about),
            pages: listOfPages(listed, page),
            content: withHelp(content),
            parts: listOfParts(parts),
            beside: beside(pages, page),
            source: CHANGE + page.file,
            version,
          };
          const html = template.replaceAll(
            /\{\{(\w+)\}\}/gu,
            (hole, name: string) => holes[name] ?? hole,
          );
          return { name: addressOf(page.file), html, parts };
        }),
      );

      yield* fs.remove(TARGET, { recursive: true, force: true });
      yield* fs.copy(THEME, TARGET);
      yield* fs.remove(paths.join(TARGET, TEMPLATE));
      yield* Effect.forEach(built, ({ name, html }) =>
        fs.writeFileString(paths.join(TARGET, name), html),
      );
      const index = built.flatMap(({ parts }) =>
        parts.map(({ level: _, ...part }) => part),
      );
      yield* fs.writeFileString(
        paths.join(TARGET, "search.json"),
        yield* toJson(index),
      );
      return { folder: TARGET, pages: built.length };
    }).pipe(
      Effect.catchTag(["PlatformError", "SchemaError"], ({ message }) =>
        DocsNotBuilt.make({ reason: message }),
      ),
    );

    return () => build;
  }),
);
