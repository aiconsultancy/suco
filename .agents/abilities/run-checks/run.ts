import { Effect } from "effect";
import { makeRun } from "suco/commands";
import { RunChecks } from "./contract.ts";

const CHECKS = ["typecheck", "lint", "test"];
const IMPORTANT = /\b(?:error|panic)\b|^\(fail\)|^\s*(?:Expected|Received)\b/u;
/** The first problems are often the cause of the others. */
const LINES = 30;

const importantLines = (text: string) => {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const important = lines.filter((line) => IMPORTANT.test(line));
  return (important.length === 0 ? lines.slice(-LINES) : important)
    .slice(0, LINES)
    .map((line) => line.slice(0, 300));
};

export const RunChecksImplementation = RunChecks.implement(
  Effect.map(
    makeRun,
    (run) => () =>
      // One at a time: the tests have time limits.
      Effect.forEach(CHECKS, (check) =>
        run("bun", "run", check).pipe(
          Effect.as([]),
          Effect.catchTag("CommandFailed", ({ reason }) =>
            Effect.succeed([[check, importantLines(reason)] as const]),
          ),
        ),
      ).pipe(
        Effect.map((failed) => ({
          passed: failed.flat().length === 0,
          problems: Object.fromEntries(failed.flat()),
        })),
      ),
  ),
);
