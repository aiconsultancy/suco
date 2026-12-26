import { Array, Effect, FileSystem, Option, Path, Schema } from "effect";

const FILE = "AGENTS.md";
const START = "<!-- suco:start -->";
const END = "<!-- suco:end -->";

/**
 * If one of these exists, Claude Code reads `AGENTS.md` only if one of them imports it. The
 * path of an import is relative to the file that it is in.
 */
const CLAUDE = [
  { name: "CLAUDE.md", line: "@AGENTS.md" },
  { name: ".claude/CLAUDE.md", line: "@../AGENTS.md" },
];
const CODE = /^ {0,3}(```|~~~)[\s\S]*?^ {0,3}\1/gmu;
const IMPORT = /(?:^|\s)@([\w./-]*AGENTS\.md)\b/gmu;

/** Each agent reads this in each session, so it is short and names no ability. */
const TEXT = [
  "Before a task of several steps that could come up again, such as a check, a report or a merge, look for a [Suco](https://github.com/aiconsultancy/suco) ability: in your `suco` tools, or with `suco list`.",
  "If none fits, make one with `create-ability`, so that the next agent finds it. Do not do this for a small edit or a question.",
];

/** The file is not as Suco needs it, so Suco did not change it. */
export class ReminderNotWritten extends Schema.TaggedError<ReminderNotWritten>()(
  "ReminderNotWritten",
  { file: Schema.String, reason: Schema.String },
) {}

interface Change {
  /** The place of the change in the text. */
  readonly at: number;
  readonly remove: string;
  readonly add: string;
}

/** The places where `marker` is a line of its own. In a sentence, it is only an example. */
const linesWith = (text: string, marker: string) =>
  [...text.matchAll(new RegExp(`^${marker}(?=[ \\t]*\\r?$)`, "gmu"))].map(
    ({ index }) => index,
  );
/** Whether a code block is still open where `text` ends. */
const isInCode = (text: string) =>
  [...text.matchAll(/^ {0,3}(?:```|~~~)/gmu)].length % 2 === 1;

/** Where the block is, or why that is not clear. */
const blockIn = (text: string) => {
  const starts = linesWith(text, START);
  const ends = linesWith(text, END);
  const [from] = starts;
  const [end] = ends;
  if (from === undefined && end === undefined) {
    return Effect.succeedNone;
  }
  if (
    from === undefined ||
    end === undefined ||
    starts.length + ends.length > 2 ||
    end < from
  ) {
    return Effect.fail(
      `It must have one ${START} and one ${END} after it, but it has ${String(starts.length)} and ${String(ends.length)}, or they are in the wrong order. Correct them first`,
    );
  }
  return isInCode(text.slice(0, from))
    ? Effect.fail(`${START} is in a code block. Change it there first`)
    : Effect.succeedSome({ from, to: end + END.length });
};

/** Take out the block and the empty line that came with it, but not the end of the line before. */
const removalOf = (
  text: string,
  { from, to }: { readonly from: number; readonly to: number },
  eol: string,
) => {
  const before = text.slice(0, from);
  const after = text.startsWith(eol, to) ? to + eol.length : to;
  const empty = to === text.length ? eol + eol : eol;
  const isEmpty =
    before.endsWith(empty) &&
    (empty !== eol || before.slice(0, -eol.length).endsWith("\n"));
  const at = isEmpty ? from - empty.length : from;
  return { at, remove: text.slice(at, after), add: "" };
};

/** The change that adds the reminder to `text` or, with `remove`, takes it out. */
export const changeOf = Effect.fnUntraced(function* (
  text: string,
  remove: boolean,
) {
  const eol = /\r?\n/u.exec(text)?.[0] ?? "\n";
  const block = [START, ...TEXT, END].join(eol);
  const found = yield* blockIn(text);
  if (Option.isNone(found)) {
    if (!remove && isInCode(text)) {
      return yield* Effect.fail("It ends in a code block that is not closed");
    }
    // Without a line break at the end of the file, there is none after the block.
    const isWhole = text === "" || text.endsWith("\n");
    const empty = text === "" ? "" : eol;
    const add = isWhole ? empty + block + eol : eol + eol + block;
    return { at: text.length, remove: "", add: remove ? "" : add };
  }
  const { from, to } = found.value;
  if (!remove) {
    const old = text.slice(from, to);
    return {
      at: from,
      remove: old === block ? "" : old,
      add: old === block ? "" : block,
    };
  }
  return removalOf(text, found.value, eol);
});

const applied = (text: string, { at, remove, add }: Change) =>
  text.slice(0, at) + add + text.slice(at + remove.length);

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Show what would change in the `AGENTS.md` of the project in `root`, and do it only
 * with `write`.
 */
export const remind = Effect.fnUntraced(function* (options: {
  readonly root: string;
  readonly remove: boolean;
  readonly write: boolean;
}) {
  const { root, remove, write } = options;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const file = paths.join(root, FILE);
  const refuse = (reason: string) => ReminderNotWritten.make({ file, reason });

  const isLink = yield* fs.readLink(file).pipe(Effect.isSuccess);
  const exists = yield* fs.exists(file);
  if (isLink && !exists) {
    return yield* refuse("It is a link to a file that is not there");
  }
  // If the file is a link that leads out of the project, Git does not show a change of it, and the
  // change could affect another project.
  const real = exists ? yield* fs.realPath(file) : file;
  if (!real.startsWith(`${yield* fs.realPath(root)}${paths.sep}`) && exists) {
    return yield* refuse("It is a link to a file outside of this project");
  }
  const bytes = exists ? yield* fs.readFile(real) : new Uint8Array();
  const text = yield* Effect.try({
    try: () => decoder.decode(bytes),
    catch: () => refuse("It is not UTF-8 text"),
  });
  const change = yield* changeOf(text, remove).pipe(Effect.mapError(refuse));
  const isChange = change.remove !== change.add;

  if (write && isChange) {
    const next = applied(text, change);
    // It had only the reminder, so Suco made it.
    yield* next === "" && !isLink
      ? fs.remove(real)
      : fs.writeFileString(real, next);
  }

  // Find the real path again, because the change can have made or removed the file.
  const agents = yield* fs
    .realPath(file)
    .pipe(Effect.orElseSucceed(() => file));
  const imports = (folder: string, claude: string) =>
    [...claude.replace(CODE, "").matchAll(IMPORT)].some(
      ([, path = ""]) => paths.join(folder, path) === FILE,
    );
  const readers = yield* Effect.forEach(CLAUDE, ({ name, line }) => {
    const path = paths.join(root, name);
    return Effect.gen(function* () {
      const claude = yield* fs.readFileString(path);
      const isSame = (yield* fs.realPath(path)) === agents;
      return {
        name,
        line,
        isReader: isSame || imports(paths.dirname(name), claude),
      };
    }).pipe(Effect.option);
  }).pipe(Effect.map(Array.getSomes));
  return {
    file,
    line: text.slice(0, change.at).split("\n").length,
    remove: change.remove,
    add: change.add,
    written: write && isChange,
    ...(!remove &&
      Array.isReadonlyArrayNonEmpty(readers) &&
      !readers.some(({ isReader }) => isReader) && {
        note: `Claude Code does not read AGENTS.md, because ${readers[0].name} does not import it. Add the line ${readers[0].line} there.`,
      }),
  };
});
