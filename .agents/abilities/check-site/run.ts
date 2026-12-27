import { Effect, FileSystem, Option, Path } from "effect";
import { CheckSite, SiteBroken } from "./contract.ts";

const START = "index.html";
/** What a visitor of one page downloads at most. A server compresses the files on the way. */
const MOST_BYTES = 100_000;
/** With this in the page, a browser loads nothing from another server. */
const POLICY = "default-src 'self'; base-uri 'none'; form-action 'none'";

const imports = new Bun.Transpiler({ loader: "js" });

const repeated = (values: ReadonlyArray<string>) =>
  values.filter((value, index) => values.indexOf(value) !== index);

/** A place for the site. It is not at the root of its server, as on GitHub Pages. */
const SERVER = "site.invalid";
const SITE = `https://${SERVER}/site/`;
const AT_ONCE = { concurrency: 16 };

const decode = (text: string) =>
  Option.getOrElse(Option.liftThrowable(decodeURIComponent)(text), () => text);

/** Where an address in a file leads, by the rules of a browser. */
const placeOf = (from: string) => (address: string) => {
  const url = URL.parse(address, SITE + from);
  return {
    address,
    /** Another server, or no server, such as `mailto:`. */
    isElsewhere: url !== null && url.host !== SERVER,
    /** Only if it is in the folder of the site. */
    file: url?.href.startsWith(SITE)
      ? decode(url.pathname.slice("/site/".length)).replace(
          /(?<=^|\/)$/u,
          START,
        )
      : undefined,
    id: decode(url?.hash.slice(1) ?? ""),
  };
};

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
const pageOf = (name: string, html: string) => {
  const { attributes, policies } = read(html);
  const valuesOf = (attribute: string) =>
    attributes
      .filter((one) => one.name === attribute)
      .map(({ value }) => value);
  const addressesOf = (isLink: boolean) =>
    attributes
      .filter((one) => one.name === "href" && (one.tag === "a") === isLink)
      .map(({ value }) => value);
  return {
    ids: valuesOf("id"),
    links: addressesOf(true).map(placeOf(name)),
    loaded: [
      ...addressesOf(false),
      ...valuesOf("src"),
      ...valuesOf("srcset").flatMap((sources) =>
        sources.split(",").map((source) => source.trim().split(/\s/u)[0] ?? ""),
      ),
    ].map(placeOf(name)),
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

export const CheckSiteImplementation = CheckSite.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    const check = Effect.fnUntraced(
      function* (folder: string) {
        const entries = yield* Effect.forEach(
          yield* fs.readDirectory(folder, { recursive: true }),
          (name) =>
            fs
              .stat(paths.join(folder, name))
              .pipe(Effect.map(({ type }) => ({ type, name }))),
          AT_ONCE,
        );
        /** The size of each file on its way to a visitor, by its address in the site. */
        const sizes = new Map(
          yield* Effect.forEach(
            entries.filter(({ type }) => type === "File"),
            ({ name }) =>
              fs
                .readFile(paths.join(folder, name))
                .pipe(
                  Effect.map(
                    (bytes) =>
                      [
                        name.replaceAll("\\", "/"),
                        Bun.gzipSync(Uint8Array.from(bytes)).byteLength,
                      ] as const,
                  ),
                ),
            AT_ONCE,
          ),
        );
        const textsOf = (kind: string) =>
          Effect.forEach(
            [...sizes.keys()].filter((name) => name.endsWith(kind)),
            (name) =>
              fs
                .readFileString(paths.join(folder, name))
                .pipe(Effect.map((text) => ({ name, text }))),
            AT_ONCE,
          );
        const modules = yield* Effect.forEach(
          yield* textsOf(".js"),
          ({ name, text }) =>
            Effect.try({
              try: () =>
                imports
                  .scanImports(text)
                  .map(({ path }) => path)
                  .map(placeOf(name)),
              catch: () =>
                SiteBroken.make({ problems: [`${name}: This is no script`] }),
            }),
        );
        // Each page can use each style and script.
        const shared = [
          ...(yield* textsOf(".css")).flatMap(({ name, text }) =>
            loadedByCss(text).map(placeOf(name)),
          ),
          ...modules.flat(),
        ];
        const pages = new Map(
          (yield* textsOf(".html")).map(
            ({ name, text }) => [name, pageOf(name, text)] as const,
          ),
        );
        if (!pages.has(START)) {
          return yield* SiteBroken.make({
            problems: [`The file ${START} is not there`],
          });
        }

        const checked = [...pages].map(([name, page]) => {
          const loaded = [...page.loaded, ...shared];
          const nowhere = page.links.filter(
            ({ isElsewhere, file = "", id }) => {
              const target = pages.get(file);
              return (
                !isElsewhere &&
                (target === undefined
                  ? !sizes.has(file)
                  : id !== "" && !target.ids.includes(id))
              );
            },
          );
          const files = new Set([name, ...loaded.map(({ file = "" }) => file)]);
          const bytes = [...files].reduce(
            (total, file) => total + (sizes.get(file) ?? 0),
            0,
          );
          const problems = [
            ...nowhere.map(
              ({ address }) => `The link ${address} leads nowhere`,
            ),
            ...loaded
              .filter(({ isElsewhere }) => isElsewhere)
              .map(({ address }) => `${address} loads from another server`),
            ...loaded
              .filter(
                ({ isElsewhere, file = "" }) =>
                  !isElsewhere && !sizes.has(file),
              )
              .map(({ address }) => `The file ${address} is not there`),
            ...page.problems,
            ...(bytes > MOST_BYTES
              ? [
                  `A visitor downloads ${bytes} bytes, compressed, and ${MOST_BYTES} is the limit`,
                ]
              : []),
          ];
          return {
            bytes,
            problems: problems.map((problem) => `${name}: ${problem}`),
          };
        });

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
