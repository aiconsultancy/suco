import { Effect, Path } from "effect";
import { makeRun } from "suco/commands";
import { EmailNotPrivate, StartWork } from "./contract.ts";

export const StartWorkImplementation = StartWork.implement(
  Effect.gen(function* () {
    const paths = yield* Path.Path;
    const run = yield* makeRun;
    const git = (...args: ReadonlyArray<string>) =>
      run("git", ...args).pipe(Effect.map((text) => text.trim()));

    return Effect.fn(function* ({ branch }) {
      const email = yield* git("config", "user.email");
      if (!email.endsWith("@users.noreply.github.com")) {
        return yield* EmailNotPrivate.make({
          email,
          next: "Set the noreply address of your GitHub account with `git config --local user.email`. It is on https://github.com/settings/emails.",
        });
      }
      const absolute = ["--path-format=absolute", "--git-common-dir"];
      const main = paths.dirname(yield* git("rev-parse", ...absolute));
      const folder = `${main}.${branch.replace("/", "-")}`;
      yield* git("fetch", "--quiet", "origin", "main");
      const from = ["--no-track", "-b", branch, folder, "origin/main"];
      yield* git("worktree", "add", "--quiet", ...from);
      yield* run("bun", "install", "--frozen-lockfile", "--cwd", folder).pipe(
        Effect.tapError(() =>
          git("worktree", "remove", "--force", folder).pipe(
            Effect.andThen(git("branch", "-D", branch)),
            Effect.ignore,
          ),
        ),
      );
      return { folder };
    });
  }),
);
