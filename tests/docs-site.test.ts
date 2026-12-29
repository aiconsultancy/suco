import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync } from "node:fs";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { aboutOf, inWords, Shape } from "../.agents/abilities/_docs/shape.ts";
import { highlight } from "../.agents/abilities/build-docs/code.ts";
import {
  addressOf,
  contentOf,
  partsOf,
  unescape,
  withHelp,
} from "../.agents/abilities/build-docs/page.ts";
import { diagrams } from "../.agents/abilities/draw-architecture/diagrams.ts";
import {
  envAt,
  withAbilities,
  write,
} from "../packages/library/tests/fixtures/own-abilities.ts";
import { here } from "./fixtures/run.ts";

const ROOT = join(import.meta.dir, "..");
const ABILITIES = ["_docs", "build-docs", "check-site"];

test("architecture diagrams match their sources and appear in the guide", async () => {
  const guide = await Bun.file(join(ROOT, "docs/architecture.md")).text();
  for (const [name, svg] of Object.entries(diagrams)) {
    const path = `theme/diagrams/${name}.svg`;
    expect(guide).toContain(`](${path})`);
    expect(await Bun.file(join(ROOT, "docs", path)).text()).toBe(svg);
  }
});
const Listed = Schema.Struct({ name: Schema.String }).pipe(
  Schema.Array,
  Schema.fromJsonString,
);
const Index = Schema.Struct({
  page: Schema.String,
  title: Schema.String,
  id: Schema.String,
  heading: Schema.String,
  text: Schema.String,
}).pipe(Schema.Array, Schema.fromJsonString);

test(
  "suco builds and checks the website of its documentation",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = `${home}/work`;
        const site = `${project}/dist/docs`;
        for (const path of [
          "README.md",
          "SUBSPACE.md",
          "docs",
          "examples/README.md",
          "package.json",
          "abilities",
          ...ABILITIES.map((name) => `.agents/abilities/${name}`),
        ]) {
          cpSync(join(ROOT, path), join(project, path), { recursive: true });
        }
        // The catalogue comes from the command itself.
        yield* write(project, {
          "packages/cli/src/main.ts": `await import("${ROOT}/packages/cli/src/main.ts");`,
        });
        const suco = (...args: ReadonlyArray<string>) =>
          sucoIn(project, ...args);
        /** Run in this process until the project changes the command that it starts. */
        const inProcess = (...args: ReadonlyArray<string>) =>
          Effect.promise(() =>
            here(args, { folder: project, env: envAt(home) }),
          );
        const read = (name: string) =>
          Effect.promise(() => Bun.file(`${site}/${name}`).text());
        const check = () =>
          inProcess("run", "check-site", "--input", '{"folder":"dist/docs"}');

        expect(
          (yield* inProcess("trust", "build-docs", "check-site")).exitCode,
        ).toBe(0);
        expect(yield* inProcess("run", "build-docs")).toMatchObject({
          stderr: "",
          exitCode: 0,
        });
        expect(yield* check()).toMatchObject({ stderr: "", exitCode: 0 });

        const abilities = yield* Schema.decodeEffect(Listed)(
          (yield* inProcess("list")).stdout,
        );
        const catalogue = yield* read("catalogue.html");
        for (const { name } of abilities) {
          expect(catalogue.includes(`id="${name}"`)).toBe(
            !ABILITIES.includes(name),
          );
        }
        // Agents do not see the readers of secrets, and neither do people here.
        expect(catalogue).not.toContain("read-fnox-secret");
        const [, builtIn = "", ...others] = catalogue.split("<section>");
        const toAdd = others.join("");
        expect(builtIn).toContain('<h2 id="built-in">');
        expect(builtIn).toContain('id="ping-host"');
        expect(builtIn).toContain("PingUnavailable");
        expect(builtIn).not.toContain('id="publish-github-pages"');
        expect(toAdd).toContain("suco add github-pages");
        expect(toAdd).toContain("SiteNotLive");
        const network = others.find((section) =>
          section.includes('id="add-network"'),
        );
        const waiting = network
          ?.split('id="wait-for-website"')[1]
          ?.split("</details>")[0];
        for (const field of [
          "url",
          "status",
          "redirects",
          "durationMs",
          "certificate",
          "StepRefused",
        ]) {
          expect(waiting).toContain(`<code>${field}</code>`);
        }
        expect(builtIn).toContain(
          "<b>Remembers:</b> something for each project, its last 20 results",
        );
        // GitHub shows this in place of the list.
        expect(catalogue).not.toContain("does not have the list");
        const write_ = yield* read("write.html");
        expect(write_).toContain('href="trust.html"');
        expect(write_).toContain('<a href="write.html" aria-current="page">');
        const parts = yield* Schema.decodeEffect(Index)(
          yield* read("search.json"),
        );
        expect(parts).toContainEqual({
          page: "secrets.html",
          title: "Secrets",
          id: "set-a-secret",
          heading: "Set a secret",
          text: expect.stringContaining("chmod 600"),
        });

        yield* write(site, {
          "write.html": write_
            .replace('href="trust.html"', 'href="trust.html#gone"')
            .replace('href="code.html"', 'href="gone.html"'),
        });
        const { stderr } = yield* check();
        expect(stderr).toContain("write.html: The link trust.html#gone leads");
        expect(stderr).toContain("write.html: The link gone.html leads");

        const start = yield* read("index.html");
        yield* write(site, {
          "index.html": `${start.replace("Content-Security-Policy", "Other")}
    <a href='#gone'>x</a><a href="tel:+44">x</a><b id='search'></b>
    <script src="https://example.com/x.js"></script>
    <img src=gone.svg srcset="gone.png 2x">{{gone}}`,
          "a.css": `@import "gone.css"; b { background: url('gone.webp') }`,
          "b.css":
            "b { background: url('favicon.svg?v=1'); mask: URL(style.css#a); clip-path: url(#a) }",
          "a.js": 'import "./gone.js"; import("https://example.com/y.js");',
          "sub/a.html": `<a href="b.html">x</a><a href="../../../package.json">x</a>
<a href="/index.html">x</a><a href="../index.html#search">x</a><a href="..">x</a>
<a href="//example.com/z">x</a><a href="%">x</a><a href="../fonts">x</a>
<img src="../fonts/">`,
          "sub/a.css": `b { background: url(../favicon.svg), url(c.png) }`,
          "sub/a.js": 'import "//example.com/z.js"; import "../page.js";',
          // The first becomes small on the way to a visitor, and the second does not.
          "long.html": "word ".repeat(200_000),
          "large.html": randomBytes(100_000).toString("base64"),
        });
        const broken = yield* check();
        expect(broken.exitCode).toBe(1);
        for (const problem of [
          "The link #gone leads nowhere",
          "The id search is there more than once",
          "https://example.com/x.js loads from another server",
          "https://example.com/y.js loads from another server",
          "The file gone.svg is not there",
          "The file gone.png is not there",
          "The file gone.css is not there",
          "The file gone.webp is not there",
          "The file ./gone.js is not there",
          "The page does not have the policy",
          "{{gone}} is not filled",
          "The file c.png is not there",
          "//example.com/z.js loads from another server",
        ]) {
          expect(broken.stderr).toContain(`index.html: ${problem}`);
        }
        for (const gone of [
          "b.html",
          "../../../package.json",
          "/index.html",
          "../fonts",
        ]) {
          expect(broken.stderr).toContain(`sub/a.html: The link ${gone} leads`);
        }
        expect(broken.stderr).toContain("sub/a.html: The file ../fonts/ is");
        expect(broken.stderr).toContain("large.html: A visitor downloads");
        expect(broken.stderr).not.toContain("long.html: A visitor");
        for (const fine of [
          "favicon.svg",
          "style.css",
          "page.js",
          "tel:",
          "#a ",
          "../index.html#search",
          "The link .. ",
          "The link //",
        ]) {
          expect(broken.stderr).not.toContain(fine);
        }

        // An ability that does not load is not left out in silence.
        yield* write(project, {
          "packages/cli/src/main.ts": `if (process.argv[2] === "add") {
  console.log('{"abilities":["gone"]}');
} else {
  await import("${ROOT}/packages/cli/src/main.ts");
}`,
        });
        expect(suco("run", "build-docs").stderr).toContain(
          "These abilities do not load: gone",
        );

        // It leaves another project as it is.
        yield* write(project, {
          "package.json": '{"name":"shop","version":"1.0.0"}',
        });
        expect(suco("run", "build-docs").stderr).toContain("DocsNotBuilt");
        expect(existsSync(`${site}/index.html`)).toBe(true);
      }),
    ),
  60_000,
);

test("a page of Markdown becomes HTML with links that work on the website", () => {
  const files = new Set(["README.md", "docs/README.md", "docs/design/b.md"]);
  const html = contentOf(
    "docs/a.md",
    `# A & B

[b](design/b.md#two) [home](README.md) [install](../README.md) [here](#c)
[code](../packages/cli/src/main.ts) [web](https://example.com/a.md)

![ability](theme/diagrams/ability.svg)

## \`c <d>\` & e

\`\`\`ts
const a = "<b>"; // done
\`\`\`
`,
    files,
  );
  for (const link of [
    "b.html#two",
    "index.html",
    "install.html",
    "#c",
    "https://github.com/aiconsultancy/suco/blob/main/packages/cli/src/main.ts",
    "https://example.com/a.md",
  ]) {
    expect(html).toContain(`href="${link}"`);
  }
  expect(html).toContain('src="diagrams/ability.svg"');
  expect(html).toContain('<span class="text">&quot;&lt;b&gt;&quot;</span>');
  const page = { file: "docs/a.md", title: "A", about: "", section: "" };
  expect(partsOf(page, html)).toMatchObject([
    { page: "a.html", id: "", heading: "", text: expect.stringContaining("b") },
    {
      heading: "c <d> & e",
      id: "c-d--e",
      level: 2,
      text: 'const a = "<b>"; // done',
    },
  ]);
  expect(
    withHelp(
      '<h2 id="c">C</h2><table></table><img src="diagrams/ability.svg" alt="Ability"><a href="x.html"><img src="diagrams/other.svg" alt="Other"></a>',
    ),
  ).toBe(
    '<h2 id="c">C<a class="anchor" href="#c" aria-label="Link to this part">#</a></h2><div class="table"><table></table></div><a class="diagram" href="diagrams/ability.svg"><img src="diagrams/ability.svg" alt="Ability"></a><a href="x.html"><img src="diagrams/other.svg" alt="Other"></a>',
  );
  expect(addressOf("examples/README.md")).toBe("examples.html");
});

test.each([
  ["sh", "suco run a # b", "word:suco,remark:# b"],
  ["sh", "echo a#b 'c # d'", "text:'c # d'"],
  ["ts", "const a = `x`; /* y\nz */", "word:const,text:`x`,remark:/* y\nz */"],
  ["ts", "// a\nconst b;", "remark:// a,word:const"],
  ["ts", String.raw`"a \" // b"`, String.raw`text:"a \" // b"`],
  ["sh", "suco\n", "word:suco"],
  ["yaml", "- id: a # b", "word:id,remark:# b"],
  ["json", '{ "a": "b" }', 'word:"a",text:"b"'],
  ["text", "const <a>", ""],
])("the words of %s in %s", (language, code, expected) => {
  const html = highlight(code, language);
  const found = [...html.matchAll(/<span class="(\w+)">(.*?)<\/span>/gsu)].map(
    ([, kind, text = ""]) => `${kind}:${text.replaceAll("&quot;", '"')}`,
  );
  expect(found.join()).toBe(expected);
  // No part of the code is lost, and none of it is HTML.
  expect(unescape(html.replaceAll(/<\/?span[^>]*>/gu, ""))).toBe(code);
  expect(html).not.toContain("<a>");
});

test.each([
  [Schema.Number, "number"],
  [Schema.Literals(["vm", "container"]), '"vm" or "container"'],
  [Schema.Literals([1, 2]), "1 or 2"],
  [Schema.Array(Schema.String), "list of text"],
  [Schema.NullOr(Schema.Boolean), "yes or no, or nothing"],
  [Schema.Record(Schema.String, Schema.Int), "number, by name"],
])("the type of a value in words", (schema, words) =>
  Schema.decodeEffect(Shape)(Schema.toJsonSchemaDocument(schema).schema).pipe(
    Effect.map((shape) => expect(inWords(shape)).toBe(words)),
    Effect.runPromise,
  ),
);

const name = Schema.NonEmptyString.annotate({ description: "A name" });
test.each([
  [Schema.String, ""],
  [name, "A name"],
  [Schema.String.annotateKey({ description: "Of both" }), "Of both"],
  [name.annotateKey({ description: "Of both" }), "A name. Of both"],
])("the website has each description of a field", (field, about) => {
  const { schema } = Schema.toJsonSchemaDocument(Schema.Struct({ field }));
  return Schema.decodeEffect(Shape)(schema).pipe(
    Effect.map(({ properties }) =>
      expect(properties?.["field"] && aboutOf(properties["field"])).toBe(about),
    ),
    Effect.runPromise,
  );
});
