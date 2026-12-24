import { Effect, FileSystem, Path } from "effect";
import { CheckSite, SiteBroken } from "./contract.ts";

const FOLDER = "site/dist";
/** What a visitor downloads at most, before compression. */
const MOST_BYTES = 200_000;
/** With this in the page, a browser loads nothing from another server. */
const POLICY = "default-src 'self'; base-uri 'none'; form-action 'none'";

const imports = new Bun.Transpiler({ loader: "js" });

const repeated = (values: ReadonlyArray<string>) =>
  values.filter((value, index) => values.indexOf(value) !== index);

const isWeb = (address: string) => /^(?:https?:)?\/\//iu.test(address);

/** The file of an address in the page. */
const fileOf = (address: string) => address.replace(/[?#].*$/u, "");

/** Each attribute in the page with the name of its element, and the policies. */
const read = (html: string) => {
  const attributes: Array<{ tag: string; name: string; value: string }> = [];
  const policies: Array<string | null> = [];
  new HTMLRewriter()
    .on('head meta[http-equiv="Content-Security-Policy" i]', {
      element: (meta) => {
        policies.push(meta.getAttribute("content"));
      },
    })
    .on("*", {
      element: (element) => {
        for (const [name = "", value = ""] of element.attributes) {
          attributes.push({ tag: element.tagName, name, value });
        }
      },
    })
    .transform(html);
  return { attributes, policies };
};

/** What a style sheet loads, with or without quotes. */
const loadedByCss = (css: string) =>
  [
    ...css.matchAll(
      /url\(\s*(["']?)(?<file>.*?)\1\s*\)|@import\s+(["'])(?<sheet>.*?)\3/giu,
    ),
  ].map(({ groups }) => groups?.["file"] ?? groups?.["sheet"] ?? "");

export const CheckSiteLive = CheckSite.live(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    const check = Effect.gen(function* () {
      const html = yield* fs.readFileString(paths.join(FOLDER, "index.html"));
      const files = yield* fs.readDirectory(FOLDER);
      const textOf = (kind: string) =>
        Effect.forEach(
          files.filter((file) => file.endsWith(kind)),
          (file) => fs.readFileString(paths.join(FOLDER, file)),
        );
      const css = yield* textOf(".css");
      const js = yield* textOf(".js");
      const modules = yield* Effect.forEach(js, (code) =>
        Effect.try({
          try: () => imports.scanImports(code).map(({ path }) => path),
          catch: () =>
            SiteBroken.make({
              problems: [`This is not JavaScript: ${code.slice(0, 80)}`],
            }),
        }),
      );

      const { attributes, policies } = read(html);
      const valuesOf = (attribute: string) =>
        attributes
          .filter(({ name }) => name === attribute)
          .map(({ value }) => value);
      const ids = valuesOf("id");
      const links = attributes
        .filter(({ tag, name }) => tag === "a" && name === "href")
        .map(({ value }) => value);
      const loaded = [
        ...attributes
          .filter(({ tag, name }) => tag !== "a" && name === "href")
          .map(({ value }) => value),
        ...valuesOf("src"),
        ...valuesOf("srcset").flatMap((sources) =>
          sources.split(",").map((source) => source.trim().split(/\s/u)[0]),
        ),
        ...css.flatMap(loadedByCss),
        ...modules.flat(),
      ].filter((address) => address !== undefined);
      // An address such as `#leaf` is a part of the file that it is in.
      const local = loaded
        .filter((address) => !isWeb(address) && fileOf(address) !== "")
        .map((address) => paths.normalize(fileOf(address)));

      const missingOf = (addresses: ReadonlyArray<string>) =>
        Effect.filter([...new Set(addresses)], (address) =>
          fs
            .exists(paths.join(FOLDER, fileOf(address)))
            .pipe(Effect.map((there) => !there)),
        );
      const missing = yield* missingOf(local);
      const nowhere = yield* missingOf(
        links.filter((link) => !/^(?:#|[a-z][a-z\d+.-]*:)/iu.test(link)),
      );
      const sizes = yield* Effect.forEach(
        new Set([
          "index.html",
          ...local.filter((file) => !missing.includes(file)),
        ]),
        (file) =>
          fs
            .stat(paths.join(FOLDER, file))
            .pipe(Effect.map(({ size }) => Number(size))),
      );
      const bytes = sizes.reduce((total, size) => total + size, 0);

      const problems = [
        ...valuesOf("href")
          .filter(
            (link) => link.startsWith("#") && !ids.includes(link.slice(1)),
          )
          .concat(nowhere)
          .map((link) => `The link ${link} leads nowhere`),
        ...repeated(ids).map((id) => `The id ${id} is there more than once`),
        ...missing.map((file) => `The file ${file} is not there`),
        ...loaded
          .filter(isWeb)
          .map((address) => `${address} loads from another server`),
        ...(policies.includes(POLICY)
          ? []
          : [`The page does not have the policy ${POLICY}`]),
        ...[...html.matchAll(/\{\{\w+\}\}/gu)].map(
          ([hole]) => `${hole} is not filled`,
        ),
        ...(bytes > MOST_BYTES
          ? [`The page has ${bytes} bytes, and ${MOST_BYTES} is the limit`]
          : []),
      ];
      return problems.length === 0
        ? { links: links.length, bytes }
        : yield* SiteBroken.make({ problems });
    }).pipe(
      Effect.catchTag("PlatformError", (cause) =>
        SiteBroken.make({ problems: [cause.message] }),
      ),
    );

    return () => check;
  }),
);
