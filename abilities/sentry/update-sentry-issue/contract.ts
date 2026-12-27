import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";
import { SENTRY_SECRETS, Summary, target } from "../_sentry/index.ts";

const { Boolean, Int, Literal, Literals, String, Struct } = Schema;

export class UpdateSentryIssue extends Ability("update-sentry-issue", {
  description:
    "Resolve one issue in Sentry, now or in the next release, open it again, ignore it for some time, or assign it to somebody. Gives its state before and after.",
  effect: "writes",
  input: {
    ...target,
    change: Schema.Union([
      Struct({
        status: Literals(["resolved", "resolvedInNextRelease", "unresolved"]),
      }),
      Struct({
        status: Literal("ignored"),
        ignoreDuration: Int.check(
          Schema.isBetween({ minimum: 1, maximum: 43_200 }),
        ).annotate({ description: "In minutes" }),
      }),
      Struct({
        assignedTo: String.annotate({
          description:
            "Such as team:23, user:42 or the email address of a person. An empty text is for nobody",
        }),
      }),
    ]),
  },
  output: {
    changed: Boolean.annotate({
      description:
        "False if Sentry left it as it was. It does not resolve an issue again in another way, so open that first",
    }),
    before: Summary,
    after: Summary,
  },
  errors: [SecretMissing, RequestFailed, RequestUncertain],
  secrets: SENTRY_SECRETS,
}) {}
