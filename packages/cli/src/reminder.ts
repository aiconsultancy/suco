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
const IMPORT = /(?:^|\s)@([\w./-]*AGENTS\.md)\b/gmu;

/** Each agent reads this in each session. So it is short, and names no ability. */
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
  /** Where it is in the text. */
  readonly at: number;
  readonly remove: string;
  readonly add: string;
}

const countOf = (text: string, part: string) => text.split(part).length - 1;

/** Where the block is, or why nobody can say. */
const blockIn = (text: string) => {
  const [starts, ends] = [countOf(text, START), countOf(text, END)];
  if (starts === 0 && ends === 0) {
    return Effect.succeedNone;
  }
  const from = text.indexOf(START);
  const to = text.indexOf(END) + END.length;
  return starts === 1 && ends === 1 && from < to - END.length
    ? Effect.succeedSome({ from, to })
    : Effect.fail(
        `It must have one ${START} and one ${END} after it, but it has ${String(starts)} and ${String(ends)}, or they are in the wrong order. Correct them first`,
      );
};

/** What to change in `text`, so that it has the reminder or, with `remove`, has it no more. */
export const changeOf = Effect.fnUntraced(function* (
  text: string,
  remove: boolean,
) {
  const eol = /\r?\n/u.exec(text)?.[0] ?? "\n";
  const block = [START, ...TEXT, END].join(eol);
  const found = yield* blockIn(text);
  if (Option.isNone(found)) {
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
  // Also take the empty line that came with the block.
  const after = text.startsWith(eol, to) ? to + eol.length : to;
  const lines = after === to ? eol + eol : eol;
  const at = text.slice(0, from).endsWith(lines) ? from - lines.length : from;
  return { at, remove: text.slice(at, after), add: "" };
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
  // Git and other projects do not show a change in a file that is somewhere else.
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

  const imports = (folder: string, claude: string) =>
    [...claude.matchAll(IMPORT)].some(
      ([, path = ""]) => paths.join(folder, path) === FILE,
    );
  const readers = yield* Effect.forEach(CLAUDE, ({ name, line }) => {
    const path = paths.join(root, name);
    return Effect.gen(function* () {
      const claude = yield* fs.readFileString(path);
      const isSame = exists && (yield* fs.realPath(path)) === real;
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
