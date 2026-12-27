import type { Check } from "./contract.ts";

type OneCheck = typeof Check.Type;

/** What a tool printed, and how it ended. */
interface Ended {
  readonly tool: string;
  readonly exitCode: number;
  readonly text: string;
  readonly seconds: number;
}

/** In characters. */
const LONGEST = 3000;
/**
 * The line of one check in prek and pre-commit: its name, many dots, and how it ended. It has 79 characters
 * or more, and a line that a check itself prints seldom looks so.
 */
const LINE =
  /^(?=.{79})[ │┌├└]*(\S.*?)\.{3,}(?:\(.*\))?(Passed|Failed|Skipped)$/gmu;
const STATUS: Readonly<Record<string, OneCheck["status"]>> = {
  Passed: "passed",
  Failed: "failed",
  Skipped: "skipped",
};

/** The end of a text, because most programs say there what is wrong. */
const outputOf = (text: string) => {
  const all = text.trim();
  const end = `… ${all.slice(-LONGEST).toWellFormed()}`;
  return all === "" ? {} : { output: all.length > LONGEST ? end : all };
};

const checksOfPreCommit = (text: string): ReadonlyArray<OneCheck> => {
  const lines = Array.from(text.matchAll(LINE));
  return lines.map((line, i) => {
    const [whole, name = "", word = ""] = line;
    const status = STATUS[word] ?? "failed";
    // All to the next check is about this one, such as `- duration: 0.30s`.
    const about = text.slice(line.index + whole.length, lines[i + 1]?.index);
    const seconds = /- duration: ([\d.]+)s$/mu.exec(about)?.[1];
    return {
      name,
      status,
      ...(seconds === undefined ? {} : { seconds: Number(seconds) }),
      ...(status === "failed" ? outputOf(about) : {}),
    };
  });
};

/**
 * The checks that a tool ran. If the text does not say which one failed, or has a form that nobody knows
 * here, such as of lefthook or of a Git hook, the tool itself is one check with the whole text.
 */
export const checksOf = ({
  tool,
  exitCode,
  text,
  seconds,
}: Ended): ReadonlyArray<OneCheck> => {
  const known = checksOfPreCommit(text);
  const status = exitCode === 0 ? "passed" : "failed";
  const isComplete =
    status === "passed"
      ? known.length > 0
      : known.some((check) => check.status === "failed");
  return isComplete
    ? known
    : [...known, { name: tool, status, seconds, ...outputOf(text) }];
};
