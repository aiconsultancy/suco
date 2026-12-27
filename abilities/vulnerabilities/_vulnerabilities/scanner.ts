import { Effect, FileSystem, Schema } from "effect";
import { makeExecute } from "suco/commands";
import { fixIn, isSame, type Package, ScanFailed, Scanned } from "./osv.ts";
import { makeReadVersions } from "./versions.ts";

const { Array, String, Struct } = Schema;
const Source = Struct({ path: String });
const Result = Struct({ source: Source, packages: Array(Scanned) });
const Report = Schema.fromJsonString(Struct({ results: Array(Result) }));
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
// It runs nothing of the project, asks no server that a `pom.xml` names, and leaves out nothing because of a file there.
const ARGS =
  "scan source --format=json --verbosity=error --all-packages --no-call-analysis=all --no-resolve --config=/dev/null";
const INSTALL =
  "Install osv-scanner 2: https://google.github.io/osv-scanner/installation";

const failed = (reason: string) =>
  ScanFailed.make({ reason: reason.slice(0, 2000) });
type Fix = { version: string; left: number; published: boolean };

export const makeScanner = Effect.gen(function* () {
  const execute = yield* makeExecute;
  const fs = yield* FileSystem.FileSystem;
  const readVersions = yield* makeReadVersions;

  const scan = Effect.fnUntraced(
    function* (what: ReadonlyArray<string>, offline: boolean, folder = ".") {
      const args = offline ? `${ARGS} --offline` : ARGS;
      const all = [...args.split(" "), ...what];
      const ended = yield* execute("osv-scanner", all, { folder });
      const said = ended.stderr.trim();
      // With 1, it found something. With more, it did not look: there is no lock file, no network or no database.
      if (ended.exitCode > 1) {
        return yield* failed(said || `Its exit code is ${ended.exitCode}`);
      }
      const { results } = yield* Schema.decodeEffect(Report)(ended.stdout);
      return { results, problems: said === "" ? [] : said.split("\n") };
    },
    Effect.catchTags({
      CommandFailed: ({ reason }) =>
        failed(reason.startsWith("NotFound") ? INSTALL : reason),
      SchemaError: ({ message }) => failed(`Not a known answer: ${message}`),
    }),
    Effect.timeoutOrElse({
      duration: "3 minutes",
      orElse: () => failed("No answer in 3 minutes"),
    }),
  );

  /** What OSV knows about these packages, also if they are in no lock file. */
  const ask = Effect.fnUntraced(
    function* <All extends ReadonlyArray<Package>>(
      packages: All,
      offline = false,
    ) {
      const file = yield* fs.makeTempFileScoped({ prefix: "suco-" });
      const list = packages.map((one) => ({ package: { ...one } }));
      const text = yield* encode({ results: [{ packages: list }] });
      yield* fs.writeFileString(file, text);
      // This is the format of osv-scanner for packages from somewhere else.
      const lock = `--lockfile=osv-scanner:${file}`;
      const { results } = yield* scan([lock], offline);
      const all = results.flatMap((one) => one.packages);
      return yield* Effect.forEach(packages, (one) =>
        Effect.fromNullishOr(all.find((known) => isSame(known.package, one))),
      );
    },
    Effect.scoped,
    Effect.catchTags({
      PlatformError: ({ message }) => failed(message),
      SchemaError: ({ message }) => failed(message),
      NoSuchElementError: () => failed("It did not look at each package"),
    }),
  );

  /** One version for each package, and how many vulnerabilities OSV knows in that one. If there are some, look for the next. */
  const findFixes = Effect.fnUntraced(function* (
    packages: ReadonlyArray<Scanned>,
    offline = false,
  ) {
    const fixes = new Map<Scanned, Fix>();
    let open = yield* Effect.forEach(
      packages,
      Effect.fnUntraced(function* (from) {
        const asked = readVersions(from.package);
        const all = offline ? [] : yield* Effect.orElseSucceed(asked, () => []);
        const published = all.map((one) => one.versionKey.version);
        return { from, now: from, published };
      }),
      { concurrency: 5 },
    );
    for (let round = 0; round < 3; round += 1) {
      const next = open.flatMap((one) => {
        const version = fixIn(one.now, one.published);
        return version ? [{ ...one, version }] : [];
      });
      if (next.length === 0) {
        break;
      }
      const wanted = next.map(({ from, version }) => ({
        ...from.package,
        version,
      }));
      const known = yield* ask(wanted, offline);
      open = next.flatMap((one, at) => {
        const now = known[at] ?? one.now;
        const left = now.groups?.length ?? 0;
        if (left < (fixes.get(one.from)?.left ?? Infinity)) {
          const published = one.published.length > 0;
          fixes.set(one.from, { version: one.version, left, published });
        }
        return left > 0 ? [{ ...one, now }] : [];
      });
    }
    return packages.map((one) => fixes.get(one) ?? null);
  });
  return { scan, ask, findFixes };
});
