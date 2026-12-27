import { Effect, Schema } from "effect";
import { type RequestFailed, RequestUncertain } from "suco/http";
import { JiraConflict, makeJira } from "../_atlassian/index.ts";
import { UpdateJiraIssue } from "./contract.ts";

const { String, Struct } = Schema;
const Now = Struct({ fields: Struct({ status: Struct({ name: String }) }) });
const Steps = Struct({
  transitions: Schema.Array(
    Struct({ id: String, name: String, to: Struct({ name: String }) }),
  ),
});
const isSame = (one: string, other: string) =>
  one.trim().toLowerCase() === other.trim().toLowerCase();
/** No error after a change says that nothing happened. */
const after = (done: string) =>
  Effect.mapError(({ host, reason }: RequestFailed | RequestUncertain) =>
    RequestUncertain.make({ host, reason: `${done} went wrong: ${reason}` }),
  );

export const UpdateJiraIssueImplementation = UpdateJiraIssue.implement(
  Effect.map(makeJira, (connect) =>
    Effect.fn(function* ({ key, status, comment }, { secrets }) {
      const jira = yield* connect(secrets.ATLASSIAN_API_TOKEN);
      const path = `/rest/api/2/issue/${key}`;
      const look = Effect.map(
        jira.get(path, Now, { fields: "status" }),
        ({ fields }) => fields.status.name,
      );
      const addComment =
        comment === undefined
          ? Effect.void
          : jira.post(`${path}/comment`, { body: comment }, String);

      const before = yield* look;
      if (status === undefined || isSame(before, status)) {
        yield* addComment;
        return {
          url: jira.linkTo(key),
          // A rule of Jira can move an issue that gets a comment.
          status:
            comment === undefined
              ? before
              : yield* look.pipe(
                  after("The comment was added. Then the look at the status"),
                ),
          changed: comment !== undefined,
        };
      }
      const { transitions } = yield* jira.get(`${path}/transitions`, Steps);
      const there = transitions.filter(({ to }) => isSame(to.name, status));
      const [step, ...others] =
        there.length === 1
          ? there
          : (there.length === 0 ? transitions : there).filter(({ name }) =>
              isSame(name, status),
            );
      if (step === undefined || others.length > 0) {
        const all = transitions.map(({ name, to }) => `${to.name} (${name})`);
        return yield* JiraConflict.make({
          reason: `There is not exactly one step from ${before} to ${status}. Possible now, with the name of the step: ${all.join(", ") || "none"}`,
        });
      }
      yield* jira.post(
        `${path}/transitions`,
        { transition: { id: step.id } },
        String,
      );
      yield* addComment.pipe(after("The status was changed. Then the comment"));
      const now = yield* look.pipe(
        after(
          `The status was changed${comment === undefined ? "" : ", and the comment was added"}. Then the look at the status`,
        ),
      );
      return { url: jira.linkTo(key), status: now, changed: true };
    }),
  ),
);
