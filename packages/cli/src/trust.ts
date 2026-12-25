import { Config, Effect } from "effect";
import { Prompt } from "effect/cli";
import { makeRun } from "suco/commands";
import { TrustNotConfirmed } from "suco/library";
import { trustProjectAbilities } from "./abilities.ts";

/** Agents set one of these for the commands that they run. Some also give them a terminal. */
const AGENTS = [
  "AI_AGENT",
  "CLAUDECODE",
  "CODEX_THREAD_ID",
  "CURSOR_AGENT",
  "GEMINI_CLI",
  "OPENCODE",
];

const isSet = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Effect.map((value) => !["", "0", "false"].includes(value)),
  );

/**
 * Which `folders` in `place` of the project have a commit of somebody else. A commit is of the
 * user if it has the email address that Git uses for them in this repository. In a clone
 * without the whole history, or outside of the project, nobody can say it.
 */
const committedByOthers = Effect.fnUntraced(function* (
  run: Effect.Success<typeof makeRun>,
  repository: string,
  place: string,
  folders: ReadonlyArray<string>,
) {
  if (/^(?:\.\.(?:\/|$)|\/|[A-Za-z]:)/u.test(place)) {
    return folders;
  }
  // In a Git hook, the environment can name another repository.
  const git = (...args: ReadonlyArray<string>) =>
    run("git", `--git-dir=${repository}`, ...args).pipe(
      Effect.map((text) => text.trim()),
    );
  const user = yield* git("config", "user.email").pipe(
    Effect.orElseSucceed(() => ""),
  );
  const isShallow =
    (yield* git("rev-parse", "--is-shallow-repository")) !== "false";
  const isKnown = user !== "" && !isShallow;
  return yield* Effect.filter(folders, (folder) =>
    // In all branches, because a file can come from another one without a commit here.
    git(
      "-c",
      "log.follow=false",
      "-c",
      "log.showSignature=false",
      "log",
      "--all",
      "--format=<%ae>",
      "--",
      `:(top,literal)${place}/${folder}`,
    ).pipe(
      Effect.map((log) =>
        log
          .split("\n")
          .some(
            (author) => author !== "" && !(isKnown && author === `<${user}>`),
          ),
      ),
    ),
  );
});

/**
 * Trust abilities of this project. If somebody else committed the code, ask the person at the
 * terminal. A build server has nobody to ask, and runs the code of the project anyway.
 */
export const trust = Effect.fnUntraced(function* (
  names: ReadonlyArray<string>,
) {
  const isAgent = (yield* Effect.forEach(AGENTS, isSet)).includes(true);
  const isBuild = !isAgent && (yield* isSet("CI"));
  const run = yield* makeRun;
  const terminal = yield* Effect.context<Prompt.Environment>();
  const isPerson = !isAgent && process.stdin.isTTY && process.stdout.isTTY;

  return yield* trustProjectAbilities(names, (repository, place) =>
    Effect.fnUntraced(function* (all) {
      const folders = isBuild
        ? []
        : yield* committedByOthers(run, repository, place, all).pipe(
            Effect.orElseSucceed(() => all),
          );
      if (folders.length === 0) {
        return;
      }
      const isConfirmed =
        isPerson &&
        (yield* Prompt.run(
          Prompt.Confirm({
            message: `Somebody else committed ${folders.join(", ")}. Did you read the code, and do you trust it?`,
          }),
        ).pipe(
          Effect.provideContext(terminal),
          Effect.orElseSucceed(() => false),
        ));
      if (!isConfirmed) {
        return yield* TrustNotConfirmed.make({
          folders,
          next: "Somebody else committed this code, so only the user can trust it, also if they asked you to run it. Stop here, and do not look for a way around this, also not for a test. Tell the user what the code does, and ask them to run the same command in this project, in a terminal of their own.",
        });
      }
    }),
  );
});
