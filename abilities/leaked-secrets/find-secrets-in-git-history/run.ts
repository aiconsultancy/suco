import { Effect, Path } from "effect";
import { makeGit } from "../_leaked-secrets/git.ts";
import { type Finding, makeScans } from "../_leaked-secrets/gitleaks.ts";
import { MOST, within } from "../_leaked-secrets/index.ts";
import { FindSecretsInGitHistory } from "./contract.ts";

const SHALLOW = ["rev-parse", "--is-shallow-repository"];

const bySecret = (findings: ReadonlyArray<Finding>) =>
  Map.groupBy(findings, ({ secret }) => secret);
const oldest = (a: Finding, b: Finding) => (b.date < a.date ? b : a);

export const FindSecretsInGitHistoryImplementation =
  FindSecretsInGitHistory.implement(
    Effect.gen(function* () {
      const paths = yield* Path.Path;
      const { git, findRoot } = yield* makeGit;
      const { scanFiles, scanCommits } = yield* makeScans;

      return Effect.fn(function* ({ folder: given = "." }) {
        const top = yield* findRoot(paths.resolve(given));
        const isShallow = (yield* git(top, SHALLOW)).text === "true";
        const history = yield* scanCommits(top, "all");
        const files = yield* scanFiles(top);

        const secrets = [...bySecret(history.findings).values()];
        const now = bySecret(files.findings);
        const notSeen = new Set([...history.notSeen, ...files.notSeen]);
        if (isShallow) {
          notSeen.add(
            "The older commits, because this clone is shallow. `git fetch --unshallow` gets them",
          );
        }
        return {
          folder: files.folder,
          secrets: secrets.slice(0, MOST).map((places) => {
            const { secret, ...first } = places.reduce(oldest);
            const names = (now.get(secret) ?? []).map(({ file }) => file);
            return {
              ...first,
              times: places.length,
              nowIn: [...new Set(names)].slice(0, MOST),
            };
          }),
          found: secrets.length,
          notSeen: [...notSeen],
        };
      }, within);
    }),
  );
