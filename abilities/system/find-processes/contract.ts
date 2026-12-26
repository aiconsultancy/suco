import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { HostsFailed, SshHosts } from "suco/hosts";

const optional = Schema.optionalKey;

export const Process = Schema.Struct({
  pid: Schema.Int,
  parent: Schema.Int,
  user: Schema.String,
  cpuPercent: Schema.Finite.annotate({
    description: "Of one CPU. On Linux, the average since the program started",
  }),
  memoryBytes: Schema.Int,
  program: Schema.String.annotate({
    description: "On Linux, only the first 15 characters",
  }),
  arguments: optional(Schema.String),
});

export class FindProcesses extends Ability("find-processes", {
  description:
    "Which programs run, and which use the most CPU or memory? Of this computer, or of several over SSH at the same time. Filter them by the name of the program or by its user.",
  effect: "reads",
  input: {
    hosts: SshHosts,
    program: optional(
      Schema.NonEmptyString.annotate({
        description: "A part of the name of the program, such as postgres",
      }),
    ),
    user: optional(Schema.NonEmptyString),
    order: optional(
      Schema.Literals(["cpu", "memory"]).annotate({
        description: "What the first ones use the most of. Default: cpu",
      }),
    ),
    limit: optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })).annotate(
        { description: "How many for each computer. Default: 10" },
      ),
    ),
    arguments: optional(
      Schema.Boolean.annotate({
        description:
          "Also give the arguments of each program. They can have passwords",
      }),
    ),
  },
  output: {
    systems: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        processes: Schema.Array(Process),
        found: Schema.Int.annotate({
          description: "How many fit, also those that are not in the list",
        }),
      }),
    ),
    failed: HostsFailed,
  },
  errors: [CommandFailed],
}) {}
