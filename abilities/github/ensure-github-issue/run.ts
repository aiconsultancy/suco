import { Effect, Schema } from "effect";
import { GithubFailed, makeRead, makeWrite } from "../_github/index.ts";
import { EnsureGithubIssue } from "./contract.ts";

const MOST = 1000;
const Issues = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  url: Schema.String,
}).pipe(Schema.Array, Schema.fromJsonString);
const Created = Schema.fromJsonString(
  Schema.Struct({ number: Schema.Int, html_url: Schema.String }),
);
const plain = (title: string) => title.trim().toLowerCase();

export const EnsureGithubIssueImplementation = EnsureGithubIssue.implement(
  Effect.gen(function* () {
    const read = yield* makeRead;
    const write = yield* makeWrite;

    // greybeard: two calls at the same moment can both create the issue, because GitHub has no conditional create.
    return Effect.fn(function* ({
      repository,
      title,
      body = "",
      labels = [],
      includeClosed,
    }) {
      // Without a filter, this does not use the search of GitHub, which does not know new issues.
      const issues = yield* read(
        [
          "issue",
          "list",
          `--repo=${repository}`,
          includeClosed ? "--state=all" : "--state=open",
          `--limit=${String(MOST + 1)}`,
          "--json=number,title,url",
        ],
        Issues,
      );
      if (issues.length > MOST) {
        return yield* GithubFailed.make({
          reason: `${repository} has more than ${String(MOST)} ${includeClosed ? "issues" : "open issues"}`,
        });
      }
      const [found, ...others] = issues.filter(
        (issue) => plain(issue.title) === plain(title),
      );
      if (found === undefined) {
        const fields = Object.entries({ title, body }).map(
          ([name, value]) => `--raw-field=${name}=${value}`,
        );
        const { number, html_url } = yield* write(
          [
            "api",
            `repos/${repository}/issues`,
            ...fields,
            ...labels.map((label) => `--raw-field=labels[]=${label}`),
          ],
          Created,
        );
        return { number, url: html_url, changed: true };
      }
      return others.length === 0
        ? { number: found.number, url: found.url, changed: false }
        : yield* GithubFailed.make({
            reason: `More than one open issue has this title: ${[found, ...others].map(({ url }) => url).join(", ")}`,
          });
    });
  }),
);
