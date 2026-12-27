import { Schema } from "effect";
import { Ability } from "suco";
import { errors, problem, secrets, timeoutSeconds } from "../_restic/index.ts";

const { Array, Finite, Int, NonEmptyString, NullOr, optionalKey } = Schema;
const { DateTimeUtcFromString: Time, String, Struct } = Schema;

export const MOST = 50;
const Snapshot = Struct({ id: String, time: Time });

export class FindResticFile extends Ability("find-restic-file", {
  description:
    "In which snapshots of restic is a file or a folder, and which versions of it are there? Gives each version one time, with the newest and the oldest snapshot that has it.",
  effect: "reads",
  input: {
    pattern: NonEmptyString.annotate({
      description:
        "A name, a pattern such as *.sql, or a whole path. Large and small letters are not the same",
    }),
    host: optionalKey(NonEmptyString),
    timeoutSeconds,
  },
  output: {
    searched: Int.annotate({
      description:
        "How many snapshots. 0 means that there is none of this host",
    }),
    versions: Array(
      Struct({
        host: String,
        path: String,
        type: String,
        size: NullOr(Finite),
        changed: Time,
        newest: Snapshot,
        oldest: Snapshot,
      }),
    ).annotate({
      description: `At most ${MOST}, and those of the newest snapshots first`,
    }),
    found: Int,
    more: Schema.Boolean,
    problem,
  },
  secrets,
  errors,
}) {}
