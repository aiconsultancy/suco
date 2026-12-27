// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Effect, Option, Schema, Stream } from "effect";
import { HttpClientRequest } from "effect/http";
import { makeRead, makeWrite } from "suco/http";
import { makeAtProject } from "../_gitlab/index.ts";
import { EnsureGitlabIssue, GitlabIssueConflict } from "./contract.ts";

const MOST = 1000;
const PAGE = 100;
const Issue = Schema.Struct({
  iid: Schema.Int,
  title: Schema.String,
  web_url: Schema.String,
});
const Issues = Issue.pipe(Schema.Array, Schema.fromJsonString);
const plain = (title: string) => title.trim().toLowerCase();

export const EnsureGitlabIssueImplementation = EnsureGitlabIssue.implement(
  Effect.gen(function* () {
    const read = yield* makeRead;
    const write = yield* makeWrite;
    const atProject = yield* makeAtProject;

    // greybeard: two calls at the same moment can both create the issue, because GitLab has no conditional create.
    return Effect.fn(function* (
      { project, title, description = "", labels = [] },
      { secrets },
    ) {
      const complete = atProject(
        project,
        Option.some(yield* secrets.GITLAB_TOKEN),
      );
      const issues = yield* Stream.paginate(1, (page) =>
        read(
          HttpClientRequest.get("/issues", {
            urlParams: { state: "opened", per_page: PAGE, page },
          }).pipe(complete),
          Issues,
        ).pipe(
          Effect.map((all) => [
            all,
            all.length < PAGE ? Option.none() : Option.some(page + 1),
          ]),
        ),
      ).pipe(Stream.take(MOST + 1), Stream.runCollect);
      const [found, ...others] = issues.filter(
        (issue) => plain(issue.title) === plain(title),
      );
      if (issues.length > MOST || others.length > 0) {
        return yield* GitlabIssueConflict.make({
          reason:
            issues.length > MOST
              ? `${project} has more than ${String(MOST)} open issues`
              : `More than one open issue has this title: ${[found, ...others].map((one) => one?.web_url).join(", ")}`,
        });
      }
      const { iid, web_url: url } =
        found ??
        (yield* write(
          HttpClientRequest.post("/issues").pipe(
            HttpClientRequest.bodyJsonUnsafe({
              title,
              description,
              labels: labels.join(","),
            }),
            complete,
          ),
          Schema.fromJsonString(Issue),
        ));
      return { iid, url, changed: found === undefined };
    });
  }),
);
