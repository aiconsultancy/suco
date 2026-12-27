import { Schema } from "effect";
import { Ability } from "suco";
import { errors, problem, secrets, timeoutSeconds } from "../_restic/index.ts";

const { Int, NonEmptyString, optionalKey, String } = Schema;

export class RestoreResticFile extends Ability("restore-restic-file", {
  description:
    "Restore a file or a folder from a snapshot of restic into a new folder, so it changes no file that is there. Find the snapshot and the path with `find-restic-file`. It restores all of it or nothing. A link stays a link, and can point to a place outside of the folder.",
  effect: "writes",
  input: {
    snapshot: String.check(Schema.isPattern(/^[\da-f]{8,64}$/u)),
    path: String.check(
      Schema.isPattern(/^\/(?:[^]*\/)?(?!\.\.?$)[^/]+$/u),
    ).annotate({
      description: "The whole path in the snapshot, without a / at the end",
    }),
    target: NonEmptyString.annotate({
      description:
        "A folder that is not there yet, or is empty. The one around it must be there. Only you can open it",
    }),
    maxBytes: optionalKey(
      Int.check(Schema.isGreaterThan(0)).annotate({
        description: "If it is larger, this restores nothing. Default: 1 GB",
      }),
    ),
    timeoutSeconds,
  },
  output: {
    restored: String.annotate({ description: "Where it is now" }),
    bytes: Int,
    problem,
  },
  secrets,
  errors,
}) {}
