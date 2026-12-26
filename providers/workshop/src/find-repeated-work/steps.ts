/** One command that an agent ran. */
export interface Ran {
  readonly session: string;
  readonly project: string;
  /** In milliseconds. */
  readonly at: number;
  readonly script: string;
}

/** Steps that agents did again and again, one after the other. */
interface Series {
  readonly steps: ReadonlyArray<string>;
  readonly times: number;
  readonly sessions: number;
  readonly projects: number;
  /** In milliseconds. */
  readonly last: number;
}

const wordsOf = (text: string) => new Set(text.split(/\s+/u));

/**
 * Each word of a command can have a secret or the name of a customer in it. So a step has only
 * words from these lists, and `…` for any other name.
 */
const PROGRAMS = wordsOf(
  `ansible-playbook biome black certbot cmake ctest cypress eslint ffmpeg gitleaks
  hugo hyperfine jest just k6 magick make mypy mysql mysqldump openssl oxfmt oxlint
  packer pandoc pg_dump pg_restore playwright pre-commit prek prettier psql pytest
  redis-cli rsync ruff scp shellcheck sqlite3 ssh tsc vagrant vitest webpack`,
);
/** These programs say nothing alone, so a step also needs a word of `SUBCOMMANDS`. */
const WITH_SUBCOMMANDS = wordsOf(
  `alchemy apt aws az brew bun bundle bunx cargo composer deno docker dotnet fly
  gcloud gem gh git glab go gradle helm heroku kubectl mise mix npm npx nix pip pnpm
  podman poetry pulumi rails rustup suco supabase systemctl terraform tofu uv uvx
  vercel wrangler yarn`,
);
/** Most subcommands that only look, such as `git status`, are not in this list. */
const SUBCOMMANDS = wordsOf(
  `add api apply audit auth backup bench benchmark build bundle cache check checkout
  checks cherry ci clean client clippy clone cloud codegen commit compose container
  containers coverage create csharpier db debug delete deploy deps dev docs down e2e
  edit ef exec export fetch fix fmt format frontend generate graphql hooks image
  images import init install integration invoke issue issues job jobs lambda lint
  list load local login logs merge migrate migration migrations package packages pick
  plan preview prisma prod production project prune pr publish pull push rebase
  release remove repo reset restart restore revert review rm rollout run runs s3
  schema scripts secret seed serve server service set setup squash staging start
  stash stop storybook submodule switch sync tag task test tests tool types typecheck
  ui unit up update upgrade validate verify version view volume watch web worker
  workflow worktree`,
);
/** These programs need two words, as in `gh pr view`. */
const HAS_TWO = wordsOf("aws az gcloud gh glab");
/** After these, a name says more, as in `npm run build`. */
const HAS_NAME =
  /^(?:bun (?:run|x)|(?:docker|podman) compose|dotnet ef|(?:npm|pnpm) (?:exec|run)|(?:mise|poetry|uv|yarn) run|bundle exec)$/u;
/** Such an option can be before a subcommand: `git -C folder add`. */
const OPTION_WITH_VALUE = /^-[Ccfnp]$/u;

/** Words that can be before a command. */
const KEYWORDS = wordsOf("! { do elif else if then until while");
/** These run the command that comes after them and their options. */
const WRAPPERS = wordsOf(
  "command exec flock nice nohup setsid sudo time timeout",
);

/** `/usr/bin/git` is `git`. */
const baseOf = (path: string) => path.replace(/^.*\//u, "");

const isProgram = (word: string) =>
  PROGRAMS.has(word) || WITH_SUBCOMMANDS.has(word);

/** Leave out the text of `<<END`, which is no command. */
const withoutTexts = (script: string) => {
  const ends: Array<string> = [];
  return script
    .split("\n")
    .filter((line) => {
      if (ends.length > 0) {
        if (line.trim() === ends[0]) {
          ends.shift();
        }
        return false;
      }
      for (const [, end = ""] of line.matchAll(
        /(?<!<)<<-?\s*["'\\]?([A-Za-z_][\w-]*)/gu,
      )) {
        ends.push(end);
      }
      return true;
    })
    .join("\n");
};

/**
 * The parts of a shell script. A comment, a continued line and white space end a word. Quotes, and
 * `&` in a redirection, are a part of a word.
 */
const TOKEN =
  /(?<=^|[\s;])#[^\n]*|\\\n|[<>]&|&>|'[^']*'|"(?:[^"\\]|\\[^])*"|\\[^]|[;|&()\n]|[^\S\n]+|[^\s;|&()'"\\]+/gu;

/** Split a shell script in its commands, and each command in its words. */
const commandsIn = (script: string) => {
  const commands: Array<ReadonlyArray<string>> = [];
  let words: Array<string> = [];
  let isInWord = false;
  for (const [token] of withoutTexts(script).matchAll(TOKEN)) {
    if (/^[;|&()\n]$/u.test(token)) {
      commands.push(words);
      words = [];
      isInWord = false;
    } else if (/^(?:#|\s|\\\n)/u.test(token)) {
      isInWord = false;
    } else {
      const part = token.replace(/^(["'])([^]*)\1$/u, "$2");
      words.push(isInWord ? `${words.pop() ?? ""}${part}` : part);
      isInWord = true;
    }
  }
  return [...commands, words];
};

/** Leave out what is before the program: `A=1 timeout 60 git push`. */
const fromProgram = (words: ReadonlyArray<string>) => {
  const start = words.findIndex(
    (word) => !KEYWORDS.has(word) && !/^\w+=/u.test(word),
  );
  const command = words.slice(Math.max(0, start));
  return WRAPPERS.has(command[0] ?? "")
    ? command.slice(command.findIndex((word) => isProgram(baseOf(word))))
    : command;
};

/** A script can have a name such as `test:e2e`. */
const nameOf = (word: string) =>
  PROGRAMS.has(word) ||
  word.split(/[:-]/u).every((part) => SUBCOMMANDS.has(part))
    ? word
    : "…";

/** The words after `program` that say what it does. */
const subcommandsOf = (program: string, words: ReadonlyArray<string>) => {
  const found: Array<string> = [];
  let missing = HAS_TWO.has(program) ? 2 : 1;
  let isValue = false;
  for (const word of words) {
    if (missing > 0 && !isValue && !word.startsWith("-")) {
      found.push(nameOf(word));
      missing -= HAS_NAME.test(`${program} ${word}`) ? 0 : 1;
    }
    isValue = !isValue && OPTION_WITH_VALUE.test(word);
  }
  return found;
};

/** What a command does, as in `gh pr view`. */
const stepOf = (words: ReadonlyArray<string>) => {
  const [path = "", ...rest] = fromProgram(words);
  const program = baseOf(path);
  if (program === "make" || program === "just") {
    return [program, ...subcommandsOf(program, rest)].join(" ");
  }
  if (PROGRAMS.has(program)) {
    return program;
  }
  const subcommands = subcommandsOf(program, rest);
  return WITH_SUBCOMMANDS.has(program) && (subcommands[0] ?? "…") !== "…"
    ? [program, ...subcommands].join(" ")
    : undefined;
};

/** The steps of a shell script. No word of them is private. */
export const stepsIn = (script: string): ReadonlyArray<string> =>
  commandsIn(script)
    .map(stepOf)
    .filter((step) => step !== undefined);

const LONGEST = 6;

/** Each series of two or more different steps. A series that occurs twice is here twice. */
const seriesIn = (steps: ReadonlyArray<string>) =>
  steps.flatMap((_, start) => {
    const next = steps.slice(start, start + LONGEST);
    const again = next.findIndex((step, index) => next.indexOf(step) < index);
    const different = again === -1 ? next : next.slice(0, again);
    return different.slice(1).map((__, index) => different.slice(0, index + 2));
  });

/**
 * Find the series of steps that agents did at least `minTimes`, and put those first that would save
 * the most calls. Leave out a series that has half of its steps in a better one.
 */
export const repeatedIn = (
  ran: ReadonlyArray<Ran>,
  minTimes: number,
  limit: number,
): ReadonlyArray<Series> => {
  const all = [...Map.groupBy(ran, ({ session }) => session)].flatMap(
    ([session, commands]) => {
      const { project = "", at = 0 } = commands.at(-1) ?? {};
      const steps = commands
        .flatMap(({ script }) => stepsIn(script))
        .filter((step, index, before) => step !== before[index - 1]);
      return seriesIn(steps).map((series) => ({
        series,
        session,
        project,
        at,
      }));
    },
  );
  const ranked = [...Map.groupBy(all, ({ series }) => series.join("\n"))]
    .filter(([, same]) => same.length >= minTimes)
    .map(([key, same]) => ({
      steps: key.split("\n"),
      times: same.length,
      sessions: new Set(same.map(({ session }) => session)).size,
      projects: new Set(same.map(({ project }) => project)).size,
      last: same.reduce((last, { at }) => Math.max(last, at), 0),
    }))
    .toSorted(
      (a, b) => b.times * (b.steps.length - 1) - a.times * (a.steps.length - 1),
    );
  const chosen: Array<Series> = [];
  for (const series of ranked) {
    const isLikeOther = chosen.some(
      ({ steps }) =>
        series.steps.filter((step) => steps.includes(step)).length * 2 >=
        series.steps.length,
    );
    if (!isLikeOther && chosen.length < limit) {
      chosen.push(series);
    }
  }
  return chosen;
};
