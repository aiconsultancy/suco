import { Schema } from "effect";
import { Ability } from "suco";
import { errors, problem, secrets, timeoutSeconds } from "../_restic/index.ts";

const { Array, Boolean, Finite, Literals, NullOr, optionalKey } = Schema;
const { DateTimeUtcFromString: Time, String, Struct } = Schema;

export class ReadResticBackups extends Ability("read-restic-backups", {
  description:
    "Are the backups of restic fine? Gives the newest snapshot of each host and its folders, how old it is, and if it is overdue. With `check`, it also looks for damage. restic does not mark a snapshot that left out files which it could not read, so only the log of the backup says that.",
  effect: "reads",
  input: {
    maxAgeHours: optionalKey(
      Finite.check(Schema.isGreaterThan(0)).annotate({
        description: "Default: 26, for a backup each day",
      }),
    ),
    check: optionalKey(
      Literals(["structure", "data"]).annotate({
        description:
          "`structure` looks if all parts are there. `data` also reads each of them, which can take hours and cost money",
      }),
    ),
    timeoutSeconds,
  },
  output: {
    backups: Array(
      Struct({
        host: String,
        paths: Array(String),
        lastId: String,
        lastTime: Time,
        ageHours: Finite,
        overdue: Boolean,
        sizeBytes: NullOr(Finite),
      }),
    ).annotate({ description: "If this is empty, there is no backup" }),
    locks: Array(
      Struct({ host: String, time: Time, exclusive: Boolean, old: Boolean }),
    ).annotate({
      description:
        "A backup that runs has one, and renews it each 5 minutes. An `old` one has more than 30, so something crashed. If it is `exclusive`, it stops all backups until a person runs `restic unlock`",
    }),
    check: Literals([
      "not checked",
      "damaged",
      "all parts are there, but nobody read them",
      "all data can be read",
    ]).annotate({
      description:
        "A backup or a `prune` that runs meanwhile can look like damage",
    }),
    problem,
  },
  secrets,
  errors,
}) {}
