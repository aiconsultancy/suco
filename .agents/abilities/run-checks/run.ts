import { Effect } from "effect";
import { makeExecute } from "suco/commands";
import { RunChecks } from "./contract.ts";

const IMPORTANT =
  /\b(?:error|panic)\b|^\(fail\)|^\s*(?:Expected|Received)\b|\blimit is\b/u;
/** The first problems are often the cause of the others. */
const LINES = 60;

const importantLines = (text: string) => {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const important = lines.filter((line) => IMPORTANT.test(line));
  return (important.length === 0 ? lines.slice(-LINES) : important)
    .slice(0, LINES)
    .map((line) => line.slice(0, 300));
};

export const RunChecksImplementation = RunChecks.implement(
  Effect.map(
    makeExecute,
    (execute) =>
      ({ onlyAffected = false }) =>
        execute("bun", [
          "tools/check/main.ts",
          ...(onlyAffected ? ["--affected"] : []),
        ]).pipe(
          Effect.map(({ exitCode, stdout, stderr }) => ({
            passed: exitCode === 0,
            times: stdout.split("\n").filter(Boolean),
            problems: exitCode === 0 ? [] : importantLines(stderr),
          })),
        ),
  ),
);
