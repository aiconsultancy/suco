import { Effect, Schema } from "effect";
import { WriteFile } from "suco/files";
import { ReadResults } from "suco/history";
import { WriteStatusPage } from "./contract.ts";

const isCheck = Schema.is(
  Schema.Struct({
    sites: Schema.Array(
      Schema.Struct({
        url: Schema.String,
        status: Schema.NullOr(Schema.Int),
        problem: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);

export const WriteStatusPageImplementation = WriteStatusPage.implement(
  Effect.gen(function* () {
    const read = yield* ReadResults;
    const write = yield* WriteFile;
    return Effect.fn(function* ({ sites }) {
      const { results } = yield* read({ ability: "check-sites", limit: 30 });
      const checks = results
        .toReversed()
        .flatMap(({ at, output }) =>
          isCheck(output) && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/u.test(at)
            ? output.sites.map((site) => ({ at, site }))
            : [],
        );
      const sections = sites.map(({ name, url }) => {
        const rows = checks
          .filter(({ site }) => site.url === url)
          .slice(0, 5)
          .map(({ at, site }) => {
            const status =
              site.problem === undefined && site.status !== null
                ? "OK"
                : "Problem";
            return `<li><strong>${status}</strong> <time>${at}</time></li>`;
          });
        const history = rows.length
          ? `<ol>${rows.join("")}</ol>`
          : "<p>No checks recorded</p>";
        return `<section><h2>${name}</h2>${history}</section>`;
      });
      return yield* write({
        path: "status.html",
        contents: `<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Site status</title>
<style>
body { font: 1rem/1.6 system-ui; max-width: 36rem; margin: 3rem auto; padding: 0 1rem; color: #183046 }
section { border-top: 1px solid #b7c6d3 }
ol { list-style: none; padding: 0 }
li { display: flex; justify-content: space-between; flex-wrap: wrap; padding: .4rem }
li:first-child { background: #e7f1fa }
time { font-variant-numeric: tabular-nums }
</style>
<main><h1>Site status</h1><p>Latest check first. All times UTC.</p>
${sections.join("\n")}
</main></html>\n`,
      });
    });
  }),
);
