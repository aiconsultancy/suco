import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { SshHost } from "suco/hosts";

export class WaitForHost extends Ability("wait-for-host", {
  description:
    "Wait until a host answers on SSH and can run a program, such as after a restart, or until the time is up. Call it before a restart to get its `bootId`, then call it again after the restart with that `bootId` as `since` so it waits for another boot id. Without `since`, it can answer while the host is still going down.",
  effect: "reads",
  input: {
    host: SshHost,
    since: Schema.optionalKey(Schema.NonEmptyString).annotate({
      description:
        "The boot id of the host before it restarts, from an earlier call. It waits until the host has another one",
    }),
    timeoutSeconds: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: 3600 }),
      ).annotate({ description: "The most time to wait. Default: 120" }),
    ),
  },
  output: {
    name: Schema.String,
    ok: Schema.Boolean.annotate({
      description:
        "True if the host answered in time and, with `since`, has another boot id",
    }),
    bootId: Schema.NullOr(Schema.String).annotate({
      description: "Null if the host did not answer, or does not have one",
    }),
    problem: Schema.optionalKey(
      Schema.String.annotate({
        description: "What was wrong at the last try, if it is not ok",
      }),
    ),
  },
  errors: [CommandFailed],
}) {}
