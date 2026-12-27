import { homedir } from "node:os";
import { Effect, FileSystem, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { CommandFailed } from "suco/commands";
import { makeGit, NO_HOOK, quote } from "../_git/index.ts";
import { CompareCommandOutput } from "./contract.ts";

/** One pipe keeps the order of both outputs. The shell also says what is not there, and makes an exit code of a crash. */
const RUN = 'cd "$1" 2>&1 && shift && "$@" 2>&1; exit $?';
const FIND = "rev-parse --show-toplevel --show-prefix HEAD";
const FORK = "merge-base --end-of-options HEAD";
const CLONE = "clone -q --shared --no-checkout --template= -o origin -- .";
const ORIGIN = "config --default= --get remote.origin.url";
const STATUS = "status --porcelain --untracked-files=normal";
const CHECKOUT = "-c core.hooksPath=/dev/null checkout -q -f --detach";
/** Without the settings that change the ends of the lines, because these can be the only difference. */
const DIFF =
  "-c core.autocrlf=false -c core.attributesFile=/dev/null diff --no-index --no-ext-diff --no-textconv --no-color --text -U3 before after";
/** In characters. */
const MOST = 10_000_000;
const MOST_SHOWN = 5000;

type Command = ReadonlyArray<string>;
/** As somebody would type it. */
const typed = (command: Command) =>
  command
    .map((part) => (/^[\w@%+=:,./-]+$/u.test(part) ? part : quote(part)))
    .join(" ");
const failed = (command: Command, reason: string) =>
  CommandFailed.make({ command: typed(command), reason });

/** A block of Markdown that no line in it can end. */
const blockOf = (title: string, diff: string, same: string) => {
  const text = (diff || same).replace(/\n$/u, "");
  const cut =
    text.length > MOST_SHOWN ? `\n… of ${text.length} characters` : "";
  const all = `${title}\n${text.slice(0, MOST_SHOWN)}${cut}`;
  const runs = Array.from(all.matchAll(/`+/gu), ([run]) => run.length + 1);
  const fence = "`".repeat(Math.max(3, ...runs));
  return `${fence}${diff ? "diff" : "text"}\n${all}\n${fence}`;
};

export const CompareCommandOutputImplementation =
  CompareCommandOutput.implement(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const gitIn = yield* makeGit;
      // The time limit of the caller is around everything.
      const git = (place: string, words: string, ...more: Command) =>
        gitIn(place, 300)([...words.split(" "), ...more]);

      return Effect.fn(
        function* ({ folder = ".", base = "main", command, setup, ignore }) {
          const facts = yield* git(paths.resolve(folder), FIND);
          const [root = "", inside = "", tip = ""] = facts.stdout.split("\n");
          const made = yield* fs.makeTempDirectoryScoped({ prefix: "suco-" });
          const temporary = yield* fs.realPath(made);
          const old = paths.join(temporary, "old");
          const noise = yield* Effect.try({
            try: () => new RegExp(ignore ?? "(?!)", "gu"),
            catch: (error) => failed(command, String(error)),
          });
          const hide = (text: string) => {
            const plain = text
              .replaceAll(old, "<folder>")
              .replaceAll(root, "<folder>");
            // In a container, it can be "/", which is in each path.
            return homedir().length > 1
              ? plain.replaceAll(homedir(), "~")
              : plain;
          };
          /** What a command prints and how it ends. That it fails is a result too. */
          const run = Effect.fnUntraced(function* (at: string, what: Command) {
            const args = ["-c", RUN, "sh", paths.join(at, inside), ...what];
            const child = yield* spawner.spawn(
              ChildProcess.make("sh", args, {
                env: NO_HOOK,
                extendEnv: true,
                stdin: "ignore",
                stderr: "ignore",
                forceKillAfter: "1 second",
              }),
            );
            const text = yield* child.stdout.pipe(
              Stream.decodeText,
              Stream.runFoldEffect(
                () => "",
                (all, part) =>
                  all.length > MOST
                    ? failed(what, `It printed more than ${MOST} characters`)
                    : Effect.succeed(all + part),
              ),
            );
            const exitCode = Number(yield* child.exitCode);
            const plain = hide(Bun.stripANSI(text)).replaceAll(noise, "…");
            return { exitCode, text: plain };
          }, Effect.scoped);

          const start = (yield* git(root, FORK, base)).stdout.trim();
          const status = yield* git(root, STATUS);
          // A clone is no worktree, so the repository does not know of it.
          yield* git(root, CLONE, old);
          // Without this, a push in the copy would go into the repository.
          const url = (yield* git(root, ORIGIN)).stdout.trim();
          yield* url === ""
            ? git(old, "remote remove origin")
            : git(old, "config remote.origin.url", url);
          yield* git(old, CHECKOUT, start);

          if (setup !== undefined) {
            const { exitCode, text } = yield* run(old, setup);
            if (exitCode !== 0) {
              const reason = `Exit code ${exitCode}\n${text.slice(-2000)}`;
              return yield* failed(setup, reason);
            }
          }
          const before = yield* run(old, command);
          const after = yield* run(root, command);

          for (const [name, { text }] of Object.entries({ before, after })) {
            yield* fs.writeFileString(paths.join(temporary, name), text);
          }
          const diff = yield* gitIn(temporary, 300)(DIFF.split(" "), [0, 1]);
          // The first four lines are the names of the files.
          const changes = diff.stdout.split("\n").slice(4).join("\n");
          const isSame =
            before.text === after.text && before.exitCode === after.exitCode;
          const note = status.stdout && " with changes that are not committed";
          const title = [
            ...(setup ? [`# Before, first: ${typed(setup)}`] : []),
            `$ ${typed(command)}${ignore ? `  # … stands for ${ignore}` : ""}`,
          ].join("\n");
          return {
            isSame,
            before: { commit: start, exitCode: before.exitCode },
            after: { commit: tip, exitCode: after.exitCode },
            hasUncommittedChanges: note !== "",
            markdown: [
              ...(isSame
                ? ["**No difference, so no evidence of a change.**\n"]
                : []),
              `- Before: ${start.slice(0, 12)}, exit code ${before.exitCode}`,
              `- After: ${tip.slice(0, 12)}${note}, exit code ${after.exitCode}\n`,
              blockOf(hide(title), changes, after.text),
            ].join("\n"),
          };
        },
        Effect.scoped,
        (work, { command, timeoutSeconds = 300 }) =>
          work.pipe(
            Effect.timeout(`${timeoutSeconds} seconds`),
            Effect.catchTag(["PlatformError", "TimeoutError"], ({ message }) =>
              failed(command, message),
            ),
          ),
      );
    }),
  );
