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
const PRIVATE = /(?:^|[\\/])\.(?:git|env(?:\.[^\\/]*)?)(?:$|[\\/])/iu;

/** In a Git hook, these can be about another repository. */
const NO_HOOK = {
  GIT_DIR: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  GIT_NAMESPACE: undefined,
};

const Repository = Schema.Struct({ nameWithOwner: Schema.String });
const Pages = Schema.Struct({
  html_url: Schema.String,
  build_type: Schema.NullOr(Schema.String).pipe(Schema.optionalKey),
  source: Schema.Struct({ branch: Schema.String, path: Schema.String }).pipe(
    Schema.NullOr,
    Schema.optionalKey,
  ),
});

const NO_BUILD: Build = {
  url: null,
  commit: null,
  status: null,
  error: { message: null },
};

const refuse = (reason: string) => SiteNotPublished.make({ reason });

export const PublishGithubPagesImplementation = PublishGithubPages.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const run = yield* makeRun;
    const execute = yield* makeExecute;
    const runGit = (
      args: ReadonlyArray<string>,
      env: Readonly<Record<string, string | undefined>> = {},
      folder = ".",
    ) =>
      execute("git", args, { folder, env: { ...NO_HOOK, ...env } }).pipe(
        Effect.flatMap(({ exitCode, stdout, stderr }) =>
          exitCode === 0
            ? Effect.succeed(stdout.trim())
            : CommandFailed.make({
                command: ["git", ...args].join(" "),
                reason:
                  `${stderr}\n${stdout}`.trim() ||
                  `Exit code ${String(exitCode)}`,
              }),
        ),
      );
    const git = (...args: ReadonlyArray<string>) => runGit(args);

    /** Who the commit is from. Everybody can read it, so do not let Git guess it. */
    const setting = (key: string) =>
      git("config", key).pipe(
        Effect.orElseSucceed(() => ""),
        Effect.filterOrFail(
          (value) => value !== "",
          () => refuse(`Git has no ${key} here. Set it with git config ${key}`),
        ),
      );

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
      const directory = paths.join(temporary, ".git");
      const runInSite = (
        args: ReadonlyArray<string>,
        env: Readonly<Record<string, string | undefined>> = {},
      ) =>
        runGit(
          args,
          {
            GIT_DIR: directory,
            GIT_COMMON_DIR: directory,
            GIT_WORK_TREE: folder,
            GIT_INDEX_FILE: paths.join(directory, "index"),
            GIT_OBJECT_DIRECTORY: paths.join(directory, "objects"),
            ...env,
          },
          folder,
        );
      const inSite = (...args: ReadonlyArray<string>) => runInSite(args);
      yield* inSite("init", "--quiet");
      yield* inSite("config", "core.autocrlf", "false");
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
      const [, link] =
        /^120000 .*\t(.*)$/mu.exec(yield* inSite("ls-files", "--stage")) ?? [];
      if (link !== undefined) {
        // Git keeps the path that it leads to, and GitHub does not follow it.
        return yield* refuse(`${link} is a link. Put the file itself there`);
      }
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
      const name = yield* setting("user.name");
      const email = yield* setting("user.email");
      const parent = before === undefined ? [] : ["-p", before];
      const commit = yield* runInSite(
        ["commit-tree", tree, "-m", `Publish the site from ${from}`, ...parent],
        // A hook also has the author and the date of the commit that it is for.
        {
          GIT_AUTHOR_NAME: name,
          GIT_AUTHOR_EMAIL: email,
          GIT_AUTHOR_DATE: undefined,
          GIT_COMMITTER_NAME: name,
          GIT_COMMITTER_EMAIL: email,
          GIT_COMMITTER_DATE: undefined,
        },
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
      const notLive = (reason: string, url?: string) =>
        SiteNotLive.make({
          commit,
          reason,
          ...(url === undefined ? {} : { url }),
        });
      const { html_url: url } = Option.isSome(pages)
        ? pages.value
        : yield* ask(
            Pages,
            "api",
            "--method",
            "POST",
            place,
            "-f",
            "build_type=legacy",
            "-f",
            `source[branch]=${BRANCH}`,
            "-f",
            "source[path]=/",
          ).pipe(Effect.mapError(({ reason }) => notLive(reason)));
      const { status, error } = yield* waitForBuild({
        commit,
        isNew: changed,
        latest: find(Build, "api", `${place}/builds/latest`).pipe(
          // A new site has no build at first.
          Effect.map(Option.getOrElse(() => NO_BUILD)),
        ),
        request: run("gh", "api", "--method", "POST", `${place}/builds`),
      }).pipe(Effect.mapError(({ reason }) => notLive(reason, url)));
      return status === "built"
        ? { url, commit, changed }
        : yield* notLive(
            error.message ?? "GitHub has not built it after 10 minutes",
            url,
          );
    });
  }),
);
