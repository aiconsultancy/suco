import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { CommandFailed, makeExecute, makeRun } from "suco/commands";
import { Build, waitForBuild } from "./build.ts";
import {
  PublishGithubPages,
  SiteNotLive,
  SiteNotPublished,
} from "./contract.ts";

const BRANCH = "gh-pages";
const REF = `refs/heads/${BRANCH}`;

/** These are never a part of a site, and can have secrets. */
const PRIVATE = /(?:^|[\\/])\.(?:git|env(?:\.[^\\/]*)?)(?:$|[\\/])/u;

const Repository = Schema.Struct({ nameWithOwner: Schema.String });
const Pages = Schema.Struct({
  html_url: Schema.String,
  build_type: Schema.NullOr(Schema.String).pipe(Schema.optionalKey),
  source: Schema.Struct({ branch: Schema.String, path: Schema.String }).pipe(
    Schema.NullOr,
    Schema.optionalKey,
  ),
});

const refuse = (reason: string) => SiteNotPublished.make({ reason });

export const PublishGithubPagesLive = PublishGithubPages.live(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const run = yield* makeRun;
    const execute = yield* makeExecute;
    const git = (...args: ReadonlyArray<string>) =>
      run("git", ...args).pipe(Effect.map((text) => text.trim()));

    /** Ask GitHub. There is no answer if it does not have such a thing. */
    const find = <A>(
      reply: Schema.Codec<A, unknown>,
      ...args: ReadonlyArray<string>
    ) =>
      Effect.gen(function* () {
        const failed = (reason: string) =>
          CommandFailed.make({ command: ["gh", ...args].join(" "), reason });
        const { exitCode, stdout, stderr } = yield* execute("gh", args);
        if (exitCode !== 0) {
          return stderr.includes("HTTP 404")
            ? Option.none<A>()
            : yield* failed(stderr.trim());
        }
        return Option.some(
          yield* Schema.decodeEffect(Schema.fromJsonString(reply))(stdout).pipe(
            Effect.mapError(({ message }) => failed(message)),
          ),
        );
      });
    const ask = <A>(
      reply: Schema.Codec<A, unknown>,
      ...args: ReadonlyArray<string>
    ) =>
      find(reply, ...args).pipe(
        Effect.flatMap(
          Effect.fromOption(() =>
            CommandFailed.make({
              command: ["gh", ...args].join(" "),
              reason: "GitHub does not have this, or you cannot read it",
            }),
          ),
        ),
      );

    const checkFolder = Effect.fnUntraced(
      function* (folder: string) {
        const files = yield* fs.readDirectory(folder, { recursive: true });
        if (!files.includes("index.html")) {
          return yield* refuse(`There is no index.html in ${folder}`);
        }
        const found = files.find((file) => PRIVATE.test(file));
        return found === undefined
          ? files.includes("CNAME")
          : yield* refuse(`${found} must not be public`);
      },
      Effect.catchTag("PlatformError", ({ message }) => refuse(message)),
    );

    /** Commit the files in a repository of its own, so the one of the user stays as it is. */
    const push = Effect.fnUntraced(function* (
      folder: string,
      remote: string,
      hasDomain: boolean,
    ) {
      const temporary = yield* fs
        .makeTempDirectoryScoped({ prefix: "suco-pages-" })
        .pipe(
          Effect.catchTag("PlatformError", ({ message }) => refuse(message)),
        );
      yield* git("init", "--quiet", temporary);
      const inSite = (...args: ReadonlyArray<string>) =>
        git(
          "-C",
          folder,
          "--git-dir",
          paths.join(temporary, ".git"),
          "--work-tree",
          ".",
          "-c",
          "core.autocrlf=false",
          ...args,
        );
      const include = (blob: string, name: string) =>
        inSite(
          "update-index",
          "--add",
          "--cacheinfo",
          `100644,${blob},${name}`,
        );

      const there = yield* git("ls-remote", remote, REF);
      const before =
        there === ""
          ? undefined
          : yield* inSite("fetch", "--quiet", "--depth=1", remote, REF).pipe(
              Effect.andThen(inSite("rev-parse", "FETCH_HEAD")),
            );
      yield* inSite("add", "--all", "--force", ".");
      // Without this, GitHub leaves out each file that starts with an underscore.
      yield* include(
        yield* inSite("hash-object", "-w", "--stdin"),
        ".nojekyll",
      );
      if (before !== undefined && !hasDomain) {
        // GitHub keeps the domain of a site in this file, and forgets it without the file.
        const [, , blob] = (yield* inSite("ls-tree", before, "CNAME")).split(
          /\s/u,
        );
        yield* blob === undefined ? Effect.void : include(blob, "CNAME");
      }
      const tree = yield* inSite("write-tree");
      if (
        before !== undefined &&
        (yield* inSite("rev-parse", `${before}^{tree}`)) === tree
      ) {
        return { commit: before, changed: false };
      }
      const from = yield* git("rev-parse", "--short", "HEAD");
      const name = yield* git("config", "user.name");
      const email = yield* git("config", "user.email");
      const commit = yield* inSite(
        "-c",
        `user.name=${name}`,
        "-c",
        `user.email=${email}`,
        "commit-tree",
        tree,
        "-m",
        `Publish the site from ${from}`,
        ...(before === undefined ? [] : ["-p", before]),
      );
      yield* inSite("push", "--quiet", remote, `${commit}:${REF}`);
      return { commit, changed: true };
    }, Effect.scoped);

    return Effect.fn(function* (input) {
      const folder = paths.resolve(input.folder);
      const hasDomain = yield* checkFolder(folder);
      const remote = yield* git("remote", "get-url", "origin");
      const { nameWithOwner } = yield* ask(
        Repository,
        "repo",
        "view",
        remote,
        "--json",
        "nameWithOwner",
      );
      const place = `repos/${nameWithOwner}/pages`;
      const pages = yield* find(Pages, "api", place);
      if (Option.isSome(pages)) {
        const { build_type: how, source } = pages.value;
        if (
          how === "workflow" ||
          source?.branch !== BRANCH ||
          source.path !== "/"
        ) {
          return yield* refuse(
            `${nameWithOwner} already has a site that does not come from the branch ${BRANCH}. Change that in its settings on GitHub, under Pages`,
          );
        }
      }
      const { commit, changed } = yield* push(folder, remote, hasDomain);
      const { html_url: url } = Option.isSome(pages)
        ? pages.value
        : yield* ask(
            Pages,
            "api",
            "--method",
            "POST",
            place,
            "-f",
            `source[branch]=${BRANCH}`,
            "-f",
            "source[path]=/",
          );
      const { status, error } = yield* waitForBuild({
        commit,
        latest: find(Build, "api", `${place}/builds/latest`).pipe(
          Effect.map(
            // A new site has no build at first.
            Option.getOrElse(() => ({
              commit: null,
              status: null,
              error: { message: null },
            })),
          ),
        ),
        request: run("gh", "api", "--method", "POST", `${place}/builds`),
      });
      return status === "built"
        ? { url, commit, changed }
        : yield* SiteNotLive.make({
            url,
            commit,
            reason: error.message ?? "GitHub has not built it after 10 minutes",
          });
    });
  }),
);
