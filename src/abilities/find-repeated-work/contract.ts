import { Schema } from "effect";
import { Ability } from "../../ability/index.ts";

export class FindRepeatedWork extends Ability("find-repeated-work", {
  description:
    "Find what agents did again and again on this computer, from the history of Claude Code, Codex and OpenCode. Each result is a series of commands that could be one ability: look for an ability that does it, and if there is none, offer the user to make it with create-ability. It gives only names that Suco knows, such as `git push`, and `…` for another name, because that can be private.",
  effect: "reads",
  input: {
    /** How far to look back. Without it: 30. */
    days: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 })),
    ),
    /** Leave out a series that is there less often. Without it: 5. */
    minTimes: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)),
    ),
  },
  output: {
    /** Those that would save the most calls come first. */
    repeated: Schema.Array(
      Schema.Struct({
        steps: Schema.Array(Schema.String),
        times: Schema.Int,
        sessions: Schema.Int,
        projects: Schema.Int,
        /** When a session that did it ran its last command. */
        last: Schema.String.annotate({ format: "date-time" }),
      }),
    ),
    /** How many commands of agents this looked at. */
    commands: Schema.Int,
    /** Agents with history that cannot be read, or not all of it. */
    unreadable: Schema.Array(Schema.String),
  },
}) {}
