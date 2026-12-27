import { Effect, FileSystem, Path, Schema } from "effect";
import { bringersIn, PackageLock } from "../_vulnerabilities/npm.ts";
import { byRank, knownOf, ScanFailed } from "../_vulnerabilities/osv.ts";
import { makeScanner } from "../_vulnerabilities/scanner.ts";
import { FindVulnerablePackages } from "./contract.ts";

const MOST = 50;
const LOCK = "package-lock.json";
/** A folder of installed packages. A lock file in it says nothing about the project. */
const INSTALLED = /^(?:.*?\/)??(?:node_modules|site-packages|vendor)(?=\/)/u;
/** These have only what somebody wrote, and not what comes with it. */
const NOT_ALL = /(?:^|\/)(?:pom\.xml|[^/]*requirements[^/]*\.txt)$/u;

export const FindVulnerablePackagesImplementation =
  FindVulnerablePackages.implement(
    Effect.gen(function* () {
      const { scan, findFixes } = yield* makeScanner;
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;

      return Effect.fn(
        function* ({ folder = ".", offline = false }) {
          const place = yield* fs.realPath(folder);
          // Many libraries keep their lock file out of Git.
          const what = ["--no-ignore", "--recursive", "."];
          const scanned = yield* scan(what, offline, place);
          const read = scanned.results.map(
            ({ source: { path }, packages }) => ({
              path,
              lockFile: paths.relative(place, path),
              packages,
            }),
          );
          const files = read.filter((one) => !INSTALLED.test(one.lockFile));
          const folders = new Set(
            read.flatMap((one) => INSTALLED.exec(one.lockFile)?.[0] ?? []),
          );
          const leftOut = `Nobody looked at the lock files of installed packages in ${[...folders].join(", ")}`;
          if (files.length === 0 && folders.size > 0) {
            const reason = `No lock file of the project has a package. ${leftOut}`;
            return yield* ScanFailed.make({ reason });
          }
          const all = files.flatMap(({ path, lockFile, packages }) =>
            packages.map((one) => ({ one, path, lockFile, ...knownOf(one) })),
          );
          const vulnerable = all
            .filter(({ vulnerabilities }) => vulnerabilities > 0)
            .toSorted(byRank);
          const first = vulnerable.slice(0, MOST);
          const fixes = yield* findFixes(
            first.map(({ one }) => one),
            offline,
          );
          const locks = files.filter(({ path }) => path.endsWith(LOCK));
          const bringers = yield* Effect.forEach(locks, ({ path }) =>
            fs.readFileString(path).pipe(
              Effect.flatMap(Schema.decodeEffect(PackageLock)),
              Effect.map((lock) => [path, bringersIn(lock.packages)] as const),
            ),
          );
          const findBringers = new Map(bringers);
          const deciding = yield* Effect.filter(files, ({ path }) =>
            fs.exists(paths.join(paths.dirname(path), "osv-scanner.toml")),
          );
          return {
            lockFiles: files.map(({ lockFile }) => lockFile),
            packages: all.length,
            vulnerable: first.map(({ one, path, ...known }, at) => {
              const { name, version } = one.package;
              const names = findBringers.get(path)?.(name, version) ?? [];
              return {
                ...known,
                name,
                version,
                groups: one.dependency_groups ?? [],
                broughtBy: names.length > 0 ? names : null,
                fix: fixes[at] ?? null,
              };
            }),
            found: vulnerable.length,
            more: vulnerable.length > MOST,
            problems: [
              ...scanned.problems,
              ...(folders.size > 0 ? [leftOut] : []),
              ...all.flatMap(({ one, lockFile }) =>
                one.package.version === ""
                  ? `Nobody looked at ${one.package.name}, because it has no version in ${lockFile}`
                  : [],
              ),
              ...files.flatMap(({ path, lockFile }) =>
                NOT_ALL.test(path)
                  ? `${lockFile} does not say what its packages need, so nobody looked at that`
                  : [],
              ),
              ...deciding.map(
                ({ lockFile }) =>
                  `The osv-scanner.toml beside ${lockFile} says what to leave out. Suco shows all, so read it first`,
              ),
            ],
          };
        },
        Effect.catchTags({
          PlatformError: ({ message }) => ScanFailed.make({ reason: message }),
          SchemaError: ({ message }) => ScanFailed.make({ reason: message }),
        }),
      );
    }),
  );
