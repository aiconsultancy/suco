import { Effect, FileSystem, Schema } from "effect";
import { makeExecute } from "suco/commands";
import { hideSecrets } from "suco/hide";
import { type Commits, ENV, makeGit } from "./git.ts";
import { failed, MOST } from "./index.ts";

const INSTALL =
  "gitleaks 8.27 or newer is not installed. Get it from https://github.com/gitleaks/gitleaks, or with `mise use -g gitleaks`";
/**
 * The report has the secrets, so it goes to stdout and never into a file. Before 8.21.3, `-` was the name of a
 * file. A version before 8.27 does not know the first option, and stops with 126 before it writes one.
 */
const GITLEAKS =
  "--max-archive-depth 0 --no-banner --no-color -l warn --exit-code 2 -f json -r -".split(
    " ",
  );
/** Its own rules, and not those of the repository. */
const OWN_RULES = { GITLEAKS_CONFIG_TOML: "[extend]\nuseDefault = true" };

/** The log of gitleaks. It can end with 0 though it could not read a part, and only this says so. */
const ERROR = /^\S+ (?:ERR|FTL) /mu;
const SKIPPED = /^\S+ WRN skipping (.*)$/gmu;
/** Such a line says what Git could not do. Another line can have a part of a file, such as of the rules. */
const FROM_GIT = /^\S+ ERR \[git\] (.*)$/gmu;

const Found = Schema.Struct({
  RuleID: Schema.String,
  File: Schema.String,
  StartLine: Schema.Int,
  Commit: Schema.String,
  Date: Schema.String,
  Secret: Schema.String,
});
type Found = typeof Found.Type;
const Report = Found.pipe(Schema.Array, Schema.fromJsonString);
const placeOf = ({ RuleID, File, StartLine, Commit }: Found) =>
  [RuleID, File, StartLine, Commit].join("\0");

export interface Finding {
  /** A hash, to know the same secret again. It is only for the abilities, and in no answer. */
  readonly secret: string;
  readonly rule: string;
  readonly file: string;
  readonly line: number;
  readonly commit: string;
  readonly date: string;
}

/** Make the functions that look for secrets. No secret leaves this file. */
export const makeScans = Effect.gen(function* () {
  const execute = yield* makeExecute;
  const fs = yield* FileSystem.FileSystem;
  const { getCommits } = yield* makeGit;
  const exists = (path: string) =>
    fs.exists(path).pipe(Effect.orElseSucceed(() => false));

  /** Run gitleaks one time. */
  const runGitleaks = Effect.fnUntraced(function* (
    folder: string,
    args: ReadonlyArray<string>,
    env: Readonly<Record<string, string>>,
  ) {
    const { exitCode, stdout, stderr } = yield* execute(
      "gitleaks",
      [...GITLEAKS, ...args],
      {
        folder,
        // Without these two, it takes the rules of the repository, or its own.
        env: {
          ...ENV,
          GITLEAKS_CONFIG: undefined,
          GITLEAKS_CONFIG_TOML: undefined,
          ...env,
        },
      },
    ).pipe(
      Effect.mapError(({ reason }) => {
        const [first = ""] = reason.split("\n");
        return failed(folder, first.startsWith("NotFound") ? INSTALL : first);
      }),
    );
    if (exitCode === 126) {
      return yield* failed(folder, INSTALL);
    }
    if (![0, 2].includes(exitCode) || ERROR.test(stderr)) {
      const fromGit = Array.from(stderr.matchAll(FROM_GIT), ([, line]) => line);
      return yield* failed(
        folder,
        fromGit.join("\n") ||
          `gitleaks stopped with the exit code ${exitCode}. If there is a .gitleaks.toml, look if it is right`,
      );
    }
    const report = yield* Schema.decodeEffect(Report)(stdout).pipe(
      Effect.mapError(() => failed(folder, "Nobody can read its report")),
    );
    const skipped = Array.from(
      stderr.matchAll(SKIPPED),
      ([, what = ""]) => `Skipped ${what}`,
    );
    return { report, skipped };
  });

  /** Run gitleaks with the rules of the repository, and also without them, to see what they hide. */
  const scan = Effect.fnUntraced(function* (
    folder: string,
    args: ReadonlyArray<string>,
    commits?: Commits,
  ) {
    const { env = {}, last = "" } = commits ?? {};
    const [shown, all] = yield* Effect.all(
      [
        runGitleaks(folder, args, env),
        runGitleaks(folder, [...args, "--ignore-gitleaks-allow"], {
          ...env,
          ...OWN_RULES,
        }),
      ],
      { concurrency: 2 },
    );
    const isTest = ({ Commit }: Found) =>
      commits !== undefined && Commit === last;
    if (commits !== undefined && !all.report.some(isTest)) {
      return yield* failed(
        folder,
        "gitleaks did not find a test key in the last commit, so it did not read all of them",
      );
    }
    const report = shown.report.filter((found) => !isTest(found));
    const places = new Set(shown.report.map(placeOf));
    const hidden = all.report.filter(
      (found) => !isTest(found) && !places.has(placeOf(found)),
    );

    const secrets = new Set(
      all.report.concat(report).map(({ Secret }) => Secret),
    );
    /** A secret can also be in the name of a file, a folder or a rule. */
    const hide = (text: string) =>
      hideSecrets(
        [...secrets].reduce((rest, one) => rest.replaceAll(one, "<key>"), text),
      );
    const skipped = [...new Set([...shown.skipped, ...all.skipped])].map(hide);
    const notSeen = skipped.slice(0, MOST);
    if (skipped.length > MOST) {
      notSeen.push(`${skipped.length - MOST} more files`);
    }
    if (hidden.length > 0) {
      notSeen.push(
        `Secrets that .gitleaks.toml or a comment gitleaks:allow hides: ${hidden.length}`,
      );
    }
    if (yield* exists(`${folder}/.gitleaksignore`)) {
      notSeen.push("The secrets that .gitleaksignore names");
    }
    return {
      folder: hide(folder),
      findings: report.map((found): Finding => ({
        secret: Bun.hash(found.Secret).toString(),
        rule: hide(found.RuleID),
        file: hide(found.File),
        line: found.StartLine,
        commit: found.Commit,
        date: found.Date,
      })),
      notSeen,
    };
  });

  const scanFiles = Effect.fnUntraced(function* (folder: string) {
    return (yield* exists(folder))
      ? yield* scan(folder, ["dir", "."])
      : yield* failed(folder, "There is no such folder");
  });
  const scanCommits = Effect.fnUntraced(function* (
    folder: string,
    which: "all" | "staged",
  ) {
    const commits = yield* getCommits(folder, which);
    return yield* scan(
      folder,
      ["git", `--log-opts=${commits.options}`, "."],
      commits,
    );
  }, Effect.scoped);
  return { scanFiles, scanCommits };
});
