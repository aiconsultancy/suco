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
const AT_ONCE = { concurrency: 16 };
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

export const BuildDocsImplementation = BuildDocs.implement(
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
      const names = pages.map(({ file }) => addressOf(file));
      const twice = names.find((name, index) => names.indexOf(name) !== index);
      if (twice !== undefined) {
        return yield* DocsNotBuilt.make({ reason: `Two pages are ${twice}` });
      }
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
            source: escape(CHANGE + page.file),
            version: escape(version),
          };
          const html = template.replaceAll(
            /\{\{(\w+)\}\}/gu,
            (hole, name: string) => holes[name] ?? hole,
          );
          return { name: addressOf(page.file), html, parts };
        }),
        AT_ONCE,
      );

      // Another folder first, so that a failure leaves the last website as it is.
      const parent = paths.dirname(TARGET);
      yield* fs.makeDirectory(parent, { recursive: true });
      const next = yield* fs.makeTempDirectoryScoped({
        directory: parent,
        prefix: ".docs-",
      });
      const folder = paths.join(next, "docs");
      yield* fs.copy(THEME, folder);
      yield* fs.remove(paths.join(folder, TEMPLATE));
      yield* Effect.forEach(
        built,
        ({ name, html }) => fs.writeFileString(paths.join(folder, name), html),
        AT_ONCE,
      );
      const index = built.flatMap(({ parts }) =>
        parts.map(({ level: _, ...part }) => part),
      );
      yield* fs.writeFileString(
        paths.join(folder, "search.json"),
        yield* toJson(index),
      );
      yield* fs
        .remove(TARGET, { recursive: true, force: true })
        .pipe(
          Effect.andThen(fs.rename(folder, TARGET)),
          Effect.uninterruptible,
        );
      return { folder: TARGET, pages: built.length };
    }).pipe(
      Effect.scoped,
      Effect.catchTag(["PlatformError", "SchemaError"], ({ message }) =>
        DocsNotBuilt.make({ reason: message }),
      ),
    );

    return () => build;
  }),
);
