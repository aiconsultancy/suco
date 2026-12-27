import { Effect } from "effect";
import { makeRun } from "suco/commands";
import { AgentNotStarted } from "../_coding-agents/index.ts";
import { makeRunAgent } from "../_coding-agents/service.ts";
import { RunCodingAgent } from "./contract.ts";

/** The settings of a repository can name programs. So Git does not get the keys of Suco. */
const STATUS = `exec env -i PATH="$PATH" HOME="$HOME" XDG_CONFIG_HOME="$XDG_CONFIG_HOME" \\
git -C "$1" --no-optional-locks -c core.fsmonitor=false status --porcelain --no-renames -z`;

export const RunCodingAgentImplementation = RunCodingAgent.implement(
  Effect.gen(function* () {
    const runAgent = yield* makeRunAgent("change");
    const run = yield* makeRun;

    return Effect.fn(function* (task, context) {
      /** The two letters of each file that is not as in the last commit. */
      const readStatus = run("sh", "-c", STATUS, "sh", task.folder).pipe(
        Effect.timeout("1 minute"),
        Effect.map((output) => {
          const files = output.split("\0").filter(Boolean);
          return new Map(files.map((one) => [one.slice(3), one.slice(0, 2)]));
        }),
      );
      const before = yield* readStatus.pipe(
        Effect.mapError((error) =>
          AgentNotStarted.make({
            agent: task.agent,
            reason: `The folder must be in a Git repository, so that you can see and undo what the agent does. ${"reason" in error ? error.reason : error.message}`,
          }),
        ),
      );
      const result = yield* runAgent(task, context);
      const after = yield* Effect.orElseSucceed(readStatus, () => undefined);
      const paths = new Set([...before.keys(), ...(after?.keys() ?? [])]);
      const files = [...paths].toSorted().map((path) => ({
        path,
        before: before.get(path) ?? null,
        after: after?.get(path) ?? null,
      }));
      return { ...result, files: after === undefined ? null : files };
    });
  }),
);
