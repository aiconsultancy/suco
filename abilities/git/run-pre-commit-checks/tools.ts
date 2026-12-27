import { NO_HOOK } from "../_git/index.ts";

const PRE_COMMIT = "run --color=never --verbose";
/** Without the last option, lefthook installs its hooks. */
const LEFTHOOK = "run pre-commit --no-tty --no-auto-install";
const LEFTHOOK_FILE =
  /^(?:\.config\/)?\.?lefthook(?:-local)?\.(?:ya?ml|toml|jsonc?)$/u;

/** Each needs its file in the repository. The first one that is installed runs. */
export const TOOLS = [
  {
    name: "prek",
    file: /^(?:prek\.toml|\.pre-commit-config\.ya?ml)$/u,
    command: `prek ${PRE_COMMIT}`,
  },
  {
    name: "pre-commit",
    file: /^\.pre-commit-config\.yaml$/u,
    command: `pre-commit ${PRE_COMMIT}`,
  },
  {
    name: "lefthook",
    file: LEFTHOOK_FILE,
    command: `lefthook ${LEFTHOOK}`,
  },
  {
    name: "lefthook",
    file: LEFTHOOK_FILE,
    command: `./node_modules/.bin/lefthook ${LEFTHOOK}`,
  },
] as const;

/** For husky, for a hook by hand, and if the program of a tool is only known to its hook. */
export const GIT_HOOK = {
  name: "git-hook",
  command: "git --no-pager hook run pre-commit",
} as const;

export type Tool = (typeof TOOLS)[number] | typeof GIT_HOOK;

export const ENV = {
  ...NO_HOOK,
  // Then lefthook gives a short text: what failed and why, and the time of each job.
  LEFTHOOK_OUTPUT: "summary,failure,success,skips",
};
