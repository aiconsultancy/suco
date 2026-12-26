import { Effect, FileSystem, Path } from "effect";
import { CheckSite, SiteBroken } from "./contract.ts";

const START = "index.html";
/** What a visitor of one page downloads at most, before compression. */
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

/** What one page has, and what it needs. */
const pageOf = (html: string) => {
  const { attributes, policies } = read(html);
  const valuesOf = (attribute: string) =>
    attributes
      .filter(({ name }) => name === attribute)
      .map(({ value }) => value);
  const addressesOf = (isLink: boolean) =>
    attributes
      .filter(({ tag, name }) => name === "href" && (tag === "a") === isLink)
      .map(({ value }) => value);
  return {
    ids: valuesOf("id"),
    links: addressesOf(true),
    loaded: [
      ...addressesOf(false),
      ...valuesOf("src"),
      ...valuesOf("srcset").flatMap((sources) =>
        sources.split(",").map((source) => source.trim().split(/\s/u)[0] ?? ""),
      ),
    ],
    problems: [
      ...repeated(valuesOf("id")).map(
        (id) => `The id ${id} is there more than once`,
      ),
      ...(policies.includes(POLICY)
        ? []
        : [`The page does not have the policy ${POLICY}`]),
      ...[...html.matchAll(/\{\{\w+\}\}/gu)].map(
        ([hole]) => `${hole} is not filled`,
      ),
    ],
  };
};

export const CheckSiteLive = CheckSite.live(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    const check = Effect.fnUntraced(
      function* (folder: string) {
        const names = yield* fs.readDirectory(folder);
        const read = (name: string) =>
          fs.readFileString(paths.join(folder, name));
        const textsOf = (kind: string) =>
          Effect.forEach(
            names.filter((name) => name.endsWith(kind)),
            read,
          );
        const modules = yield* Effect.forEach(yield* textsOf(".js"), (code) =>
          Effect.try({
            try: () => imports.scanImports(code).map(({ path }) => path),
            catch: () =>
              SiteBroken.make({
                problems: [`This is not JavaScript: ${code.slice(0, 80)}`],
              }),
          }),
        );
        // Each page can use each style and script.
        const shared = [
          ...(yield* textsOf(".css")).flatMap(loadedByCss),
          ...modules.flat(),
        ];
        const start = yield* read(START);
        const pages = new Map([
          [START, pageOf(start)],
          ...(yield* Effect.forEach(
            names.filter((name) => name.endsWith(".html") && name !== START),
            (name) =>
              read(name).pipe(
                Effect.map((html) => [name, pageOf(html)] as const),
              ),
          )),
        ]);

        const checked = yield* Effect.forEach(
          pages,
          Effect.fnUntraced(function* ([name, page]) {
            const loaded = [...page.loaded, ...shared];
            // An address such as `#leaf` is a part of the file that it is in.
            const local = new Set(
              loaded
                .filter((address) => !isWeb(address) && fileOf(address) !== "")
                .map((address) => paths.normalize(fileOf(address))),
            );
            const missing = yield* Effect.filter(local, (file) =>
              fs
                .exists(paths.join(folder, file))
                .pipe(Effect.map((there) => !there)),
            );
            const nowhere = yield* Effect.filter(
              page.links.filter((link) => !/^[a-z][a-z\d+.-]*:/iu.test(link)),
              Effect.fnUntraced(function* (link) {
                const file = fileOf(link) === "" ? name : fileOf(link);
                const [, id = ""] = link.split("#");
                const target = pages.get(file);
                return target === undefined
                  ? !(yield* fs.exists(paths.join(folder, file)))
                  : id !== "" && !target.ids.includes(id);
              }),
            );
            const sizes = yield* Effect.forEach(
              [name, ...[...local].filter((file) => !missing.includes(file))],
              (file) =>
                fs
                  .stat(paths.join(folder, file))
                  .pipe(Effect.map(({ size }) => Number(size))),
            );
            const bytes = sizes.reduce((total, size) => total + size, 0);
            return {
              bytes,
              problems: [
                ...nowhere.map((link) => `The link ${link} leads nowhere`),
                ...missing.map((file) => `The file ${file} is not there`),
                ...loaded
                  .filter(isWeb)
                  .map((address) => `${address} loads from another server`),
                ...page.problems,
                ...(bytes > MOST_BYTES
                  ? [
                      `The page has ${bytes} bytes, and ${MOST_BYTES} is the limit`,
                    ]
                  : []),
              ].map((problem) => `${name}: ${problem}`),
            };
          }),
        );

        const problems = checked.flatMap((page) => page.problems);
        return problems.length === 0
          ? {
              pages: pages.size,
              links: [...pages.values()].flatMap(({ links }) => links).length,
              bytes: Math.max(...checked.map(({ bytes }) => bytes)),
            }
          : yield* SiteBroken.make({ problems });
      },
      Effect.catchTag("PlatformError", (cause) =>
        SiteBroken.make({ problems: [cause.message] }),
      ),
    );

    return ({ folder }) => check(folder);
  }),
);
