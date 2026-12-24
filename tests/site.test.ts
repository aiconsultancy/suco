import { expect, test } from "bun:test";
import { cpSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Effect, Schema } from "effect";
import {
  withAbilities,
  write,
} from "../packages/library/tests/fixtures/own-abilities.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const Listed = Schema.Struct({ name: Schema.String }).pipe(
  Schema.Array,
  Schema.fromJsonString,
);

test(
  "suco builds and checks its own website",
  () =>
    withAbilities({}, (_suco, home, _start, sucoIn) =>
      Effect.gen(function* () {
        const project = `${home}/work`;
        for (const folder of [
          "site",
          ".agents/abilities/build-site",
          ".agents/abilities/check-site",
        ]) {
          cpSync(`${ROOT}${folder}`, `${project}/${folder}`, {
            recursive: true,
          });
        }
        const suco = (...args: ReadonlyArray<string>) =>
          sucoIn(project, ...args);
        expect(suco("trust", "build-site", "check-site").exitCode).toBe(0);
        expect(suco("run", "build-site")).toMatchObject({
          stderr: "",
          exitCode: 0,
        });
        expect(suco("run", "check-site")).toMatchObject({
          stderr: "",
          exitCode: 0,
        });

        // The shelf has each ability of Suco, also one that is new.
        const page = `${project}/site/dist/index.html`;
        const html = yield* Effect.promise(() => Bun.file(page).text());
        const abilities = yield* Schema.decodeEffect(Listed)(
          suco("list").stdout,
        );
        for (const { name } of abilities) {
          expect(html).toContain(`id="${name}"`);
        }

        yield* Effect.promise(() =>
          Bun.write(
            page,
            `${html.replace("Content-Security-Policy", "Other")}
            <a href='#gone'>x</a><a href="gone.html">x</a><a href="tel:+44">x</a><b id='find'></b>
            <script src="https://example.com/x.js"></script>
            <img src=gone.svg srcset="gone.png 2x">{{gone}}`,
          ),
        );
        yield* write(`${project}/site/dist`, {
          "a.css": `@import "gone.css"; b { background: url('gone.webp') }`,
          "b.css":
            "b { background: url('favicon.svg?v=1'); mask: URL(aicd.svg#a); clip-path: url(#a) }",
          "a.js": 'import "./gone.js"; import("https://example.com/y.js");',
        });
        const { stderr, exitCode } = suco("run", "check-site");
        expect(exitCode).toBe(1);
        for (const problem of [
          "The link #gone leads nowhere",
          "The link gone.html leads nowhere",
          "The id find is there more than once",
          "https://example.com/x.js loads from another server",
          "https://example.com/y.js loads from another server",
          "The file gone.svg is not there",
          "The file gone.png is not there",
          "The file gone.css is not there",
          "The file gone.webp is not there",
          "The file gone.js is not there",
          "The page does not have the policy",
          "{{gone}} is not filled",
        ]) {
          expect(stderr).toContain(problem);
        }
        for (const fine of ["favicon.svg", "aicd.svg", "tel:", "#a "]) {
          expect(stderr).not.toContain(fine);
        }

        // In another project, it leaves the website as it is.
        yield* write(`${project}/site`, { "index.html": "<h1>Theirs</h1>" });
        expect(suco("run", "build-site")).toMatchObject({
          stderr: expect.stringContaining("SiteNotBuilt"),
          exitCode: 1,
        });
        expect(existsSync(page)).toBe(true);
      }),
    ),
  60_000,
);
