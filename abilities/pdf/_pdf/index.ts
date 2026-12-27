import { realpath } from "node:fs/promises";
import { Effect, FileSystem, Path, Redacted, Schema, type Scope } from "effect";
import { type AbilitySecrets, SecretMissing } from "suco";
import { makeExecute } from "suco/commands";

/** There is no new file, and none has changed. */
export class PdfFailed extends Schema.TaggedError<PdfFailed>()("PdfFailed", {
  reason: Schema.String,
}) {}

export const failed = (reason: string) =>
  PdfFailed.make({ reason: reason.trim().slice(0, 2000) });
export const errors = [PdfFailed, SecretMissing] as const;
export const secrets = { PDF_PASSWORD: "the password of a PDF that has one" };
export const upTo = (minimum: number, maximum: number, description: string) =>
  Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum, maximum })).annotate({
      description,
    }),
  );
export const timeoutSeconds = upTo(1, 300, "For all of it. Default: 60");
export const pagesIn = (most: number) => ({
  file: Schema.NonEmptyString,
  from: upTo(1, 100_000, "The first page. Default: 1"),
  to: upTo(1, 100_000, `The last page. It gives ${String(most)} at most`),
  timeoutSeconds,
});
export const problem = Schema.NullOr(Schema.String).annotate({
  description:
    "What Poppler or qpdf said. If it is set, a part of a page can be missing, for example because the file is damaged",
});
export const problemIn = (said: string) => said.trim().slice(0, 2000) || null;
export const rest = {
  found: Schema.Int.annotate({
    description: "How many pages Poppler reports for the file",
  }),
  next: Schema.NullOr(Schema.Int).annotate({
    description: "If there are more pages, give it as `from`",
  }),
  problem,
};
export const rangeOf = (from: number, last: number) =>
  ["-f", String(from), "-l", String(last)] as const;
export const restOf = (found: number, last: number, said: string) => ({
  found,
  next: last < found ? last + 1 : null,
  problem: problemIn(said),
});

/** The last such lines: an older Poppler prints a title as it is, and that can have such lines too. */
const INFO = /.*^Pages: +(\d+)\s+Encrypted: +([^\n]+)/msu;
const LOCKED = /^Command Line Error: Incorrect password$/mu;
/** No program needs the password there. */
const CLEAR_ENV = { PDF_PASSWORD: undefined };

type Secrets = AbilitySecrets<typeof secrets>;
export const makePdf = Effect.gen(function* () {
  const execute = yield* makeExecute;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  type FileFailed = Effect.Error<ReturnType<typeof fs.link>>;
  type Failed = PdfFailed | SecretMissing | FileFailed;
  type Work<A> = Effect.Effect<A, Failed, Scope.Scope>;

  const run = (
    program: "pdfinfo" | "pdftotext" | "pdftoppm" | "qpdf",
    args: ReadonlyArray<string>,
    options?: Parameters<typeof execute>[2],
    ok: ReadonlyArray<number> = program === "qpdf" ? [0, 3] : [0],
  ) =>
    execute(program, args, { ...options, env: CLEAR_ENV }).pipe(
      Effect.mapError(({ reason }) =>
        failed(
          reason.startsWith("NotFound")
            ? `${program} is not installed. Install ${program === "qpdf" ? "qpdf" : "Poppler (poppler-utils)"}`
            : reason,
        ),
      ),
      Effect.filterOrFail(
        // With 3, `qpdf` did it, and says what is wrong with the file.
        ({ exitCode }) => ok.includes(exitCode),
        ({ exitCode, stderr }) =>
          failed(stderr || `${program} ended with ${String(exitCode)}`),
      ),
    );

  /**
   * The real folder of a file, as the system finds it: it follows a link before a `..` after it. The
   * `realPath` of Effect takes the `..` away first, and then this is another folder.
   */
  const placeOf = (file: string) => {
    const name = paths.basename(file);
    const keep = name !== "" && name !== "." && name !== "..";
    return Effect.tryPromise({
      try: () => realpath(keep ? paths.dirname(file) : file),
      catch: (e) => failed(String(e)),
    }).pipe(Effect.map((dir) => (keep ? paths.join(dir, name) : dir)));
  };

  const look = Effect.fnUntraced(function* (path: string) {
    const { stdout } = yield* run("pdfinfo", [path]);
    const [, pages, rights = ""] = INFO.exec(stdout) ?? [];
    if (pages === undefined) {
      return yield* failed(`pdfinfo gave no number of pages: ${stdout}`);
    }
    const copyAllowed = !rights.includes("copy:no");
    return { path, found: Number(pages), copyAllowed, said: "" };
  });

  /** Poppler takes a password only as an argument, so it gets a copy without one. */
  const unlock = Effect.fnUntraced(function* (path: string, given: Secrets) {
    const stdin = `${Redacted.value(yield* given.PDF_PASSWORD)}\n`;
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "suco-pdf-" });
    const copy = paths.join(folder, "copy.pdf");
    const qpdf = (...args: ReadonlyArray<string>) =>
      run("qpdf", ["--password-file=-", ...args], { stdin });
    // This also prints the password.
    const { stdout } = yield* qpdf("--show-encryption", path);
    const { stderr } = yield* qpdf("--decrypt", path, copy);
    return {
      ...(yield* look(copy)),
      copyAllowed: !stdout.includes("extract for any purpose: not allowed"),
      said: stderr,
    };
  });

  /** Find a PDF that each program can read. It asks for the password only if the PDF has one. */
  const open = Effect.fnUntraced(function* (file: string, given: Secrets) {
    const path = yield* placeOf(file);
    return yield* look(path).pipe(
      Effect.catchIf(
        ({ reason }) => LOCKED.test(reason),
        () => unlock(path, given),
      ),
    );
  });

  const inTime = <A>(work: Work<A>, seconds = 60) =>
    work.pipe(
      Effect.timeoutOrElse({
        duration: `${seconds} seconds`,
        orElse: () => failed(`It was not ready in ${String(seconds)} seconds`),
      }),
    );

  /** At the end, nothing is left of its copies and drafts. */
  const tidy = <A>(work: Work<A>) =>
    work.pipe(
      Effect.scoped,
      Effect.catchTag("PlatformError", ({ message }) => failed(message)),
    );

  /**
   * Make a draft beside `file`, and then give it its name. So it is there completely or not at all.
   * `finish` is after the time limit, because the limit could hide that it is done.
   */
  const write = <A>(
    file: string,
    make: (draft: string, path: string) => Work<A>,
    finish: typeof fs.link,
    seconds?: number,
    replace = false,
  ) =>
    Effect.gen(function* () {
      const path = yield* placeOf(file);
      if (!replace && (yield* fs.exists(path))) {
        return yield* failed(`${path} is there already`);
      }
      const before = yield* fs
        .stat(path)
        .pipe(Effect.orElseSucceed(() => undefined));
      const folder = yield* fs.makeTempDirectoryScoped({
        directory: paths.dirname(path),
        prefix: ".suco-pdf-",
      });
      const draft = paths.join(folder, "draft");
      const made = yield* inTime(make(draft, path), seconds);
      if (before?.type === "File") {
        yield* fs.chmod(draft, before.mode & 0o777);
      }
      yield* finish(draft, path).pipe(
        Effect.mapError(({ message }) => failed(`No ${path}: ${message}`)),
      );
      return made;
    }).pipe(tidy);

  const read = <A>(work: Work<A>, seconds?: number) =>
    tidy(inTime(work, seconds));

  return { look, open, read, run, write };
});
