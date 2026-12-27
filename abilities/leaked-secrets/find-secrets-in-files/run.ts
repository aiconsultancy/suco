import { Effect, Path } from "effect";
import { makeGit } from "../_leaked-secrets/git.ts";
import { makeScans } from "../_leaked-secrets/gitleaks.ts";
import { failed, MOST, within } from "../_leaked-secrets/index.ts";
import { FindSecretsInFiles } from "./contract.ts";

const STAGED = "diff --cached --quiet --no-ext-diff -O/dev/null".split(" ");
const IGNORED = ["check-ignore", "-z", "--stdin"];

export const FindSecretsInFilesImplementation = FindSecretsInFiles.implement(
  Effect.gen(function* () {
    const paths = yield* Path.Path;
    const { git, findRoot } = yield* makeGit;
    const { scanFiles, scanCommits } = yield* makeScans;

    const scanStaged = Effect.fnUntraced(function* (folder: string) {
      const { exitCode } = yield* git(folder, STAGED, { ok: [0, 1] });
      return exitCode === 0
        ? yield* failed(folder, "Nothing is staged. Stage your files first")
        : yield* scanCommits(folder, "staged");
    });

    return Effect.fn(function* ({ folder: given = ".", staged = false }) {
      const place = paths.resolve(given);
      const top = staged ? yield* findRoot(place) : place;
      const { folder, findings, notSeen } = yield* staged
        ? scanStaged(top)
        : scanFiles(top);
      const shown = findings.slice(0, MOST);
      const names = shown.map(({ file }) => file).join("\0");
      // The exit code is 1 if it ignores none of them, and 128 in a folder without Git.
      const { text } = yield* git(top, IGNORED, {
        ok: [0, 1, 128],
        stdin: names,
      });
      const ignored = new Set(text.split("\0"));
      return {
        folder,
        secrets: shown.map(({ rule, file, line }) => ({
          rule,
          file,
          line,
          ignored: ignored.has(file),
        })),
        found: findings.length,
        notSeen,
      };
    }, within);
  }),
);
