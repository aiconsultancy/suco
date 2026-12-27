// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Effect, Option, Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { ifSet } from "suco";
import { makeRead } from "suco/http";
import { makeAtProject } from "../_gitlab/index.ts";
import { ReadGitlabPipelineFailure } from "./contract.ts";

const JOBS = 10;
/** In characters. The end says why a job failed. */
const LOG = 4000;
const Pipeline = Schema.fromJsonString(
  Schema.Struct({ status: Schema.String }),
);
const Jobs = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  failure_reason: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  allow_failure: Schema.Boolean,
  web_url: Schema.String,
}).pipe(Schema.Array, Schema.fromJsonString);

export const ReadGitlabPipelineFailureImplementation =
  ReadGitlabPipelineFailure.implement(
    Effect.gen(function* () {
      const read = yield* makeRead;
      const atProject = yield* makeAtProject;

      return Effect.fn(function* (
        { project, pipelineId, logs = false },
        { secrets },
      ) {
        const token = yield* ifSet(secrets.GITLAB_TOKEN);
        const complete = atProject(project, token);
        const secret = Option.map(token, Redacted.value);
        const get = <A>(
          path: string,
          reply: Schema.Codec<A, string>,
          urlParams = {},
        ) => read(complete(HttpClientRequest.get(path, { urlParams })), reply);
        // Hide the token before cutting so a cut never leaves a partial secret behind.
        const hide = (text: string) =>
          Option.match(secret, {
            onNone: () => text,
            onSome: (value) =>
              value.length >= 8 ? text.replaceAll(value, "<redacted>") : text,
          });
        const readLog = (id: number) =>
          get(`/jobs/${String(id)}/trace`, Schema.String).pipe(
            Effect.match({
              onSuccess: (raw) => {
                const text = hide(raw);
                return {
                  log: text.slice(-LOG),
                  truncated: text.length > LOG,
                };
              },
              onFailure: ({ reason }) => ({ problem: reason }),
            }),
          );

        const path = `/pipelines/${String(pipelineId)}`;
        const { status } = yield* get(path, Pipeline);
        const jobs = yield* get(`${path}/jobs`, Jobs, {
          "scope[]": "failed",
          per_page: JOBS + 1,
        });
        const failedJobs = yield* Effect.forEach(
          jobs.slice(0, JOBS),
          Effect.fnUntraced(function* (job) {
            return {
              id: job.id,
              name: job.name,
              failureReason: job.failure_reason ?? null,
              allowFailure: job.allow_failure,
              url: job.web_url,
              ...(logs ? yield* readLog(job.id) : {}),
            };
          }),
          { concurrency: 3 },
        );
        return { status, failedJobs, more: jobs.length > JOBS };
      });
    }),
  );
