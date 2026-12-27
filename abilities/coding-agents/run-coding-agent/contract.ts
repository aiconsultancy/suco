import { Schema } from "effect";
import { Ability } from "suco";
import { AGENT } from "../_coding-agents/index.ts";

export class RunCodingAgent extends Ability("run-coding-agent", {
  description:
    "Start a paid coding agent, which is Claude Code, Codex or OpenCode, for a task in a Git repository. It works without a question to you, can use the network, can reach files outside of the folder, and runs the settings of the project, such as plugins, hooks and MCP servers. Use it only in a folder that you trust.",
  effect: "destroys",
  ...AGENT,
  output: {
    ...AGENT.output,
    files: Schema.Struct({
      path: Schema.String,
      before: Schema.NullOr(Schema.String),
      after: Schema.NullOr(Schema.String),
    })
      .pipe(Schema.Array, Schema.NullOr)
      .annotate({
        description:
          "What `git status --porcelain` says before and after the run, such as `??` for a new file, or null for a file that is as in the last commit. Each path is from the top of the repository. What the agent committed is not in it. All of it is null if Git could not read the files after the run",
      }),
  },
}) {}
