import {
  DateTime,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
  Stream,
} from "effect";
import { UserDirectories } from "effect/persistence";
import type { Ran } from "./steps.ts";

/** The database of OpenCode is there, but this version cannot read it. */
class DatabaseUnreadable extends Schema.TaggedError<DatabaseUnreadable>()(
  "DatabaseUnreadable",
  { cause: Schema.Defect() },
) {}
const unreadable = (cause: unknown) => DatabaseUnreadable.make({ cause });

/** Agents also write code that runs commands: `shell({ command: "git push" })`. */
const IN_CODE =
  /\b(?:command|cmd):\s*(?:`((?:[^`\\]|\\[^])*)`|"((?:[^"\\]|\\[^])*)"|'((?:[^'\\]|\\[^])*)')/gu;

const scriptsIn = (code: string) =>
  [...code.matchAll(IN_CODE)].map(([, template, double, single]) =>
    (template ?? double ?? single ?? "")
      .replaceAll(/\$\{[^{}]*\}/gu, "x")
      .replaceAll(String.raw`\n`, "\n")
      .replaceAll(/\\([^])/gu, "$1"),
  );

/** `["bash", "-lc", "git push"]` runs its last word. */
const scriptOf = (command: string | ReadonlyArray<string>) => {
  if (typeof command === "string") {
    return command;
  }
  return /^-l?c$/u.test(command[1] ?? "")
    ? (command[2] ?? "")
    : command.join(" ");
};

const Json = <A, I>(schema: Schema.Codec<A, I>) =>
  Schema.decodeOption(Schema.fromJsonString(schema));

const claudeLine = Json(
  Schema.Struct({
    timestamp: Schema.DateTimeUtcFromString,
    cwd: Schema.String,
    message: Schema.Struct({ content: Schema.Array(Schema.Unknown) }),
  }),
);
const claudeCall = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("tool_use"),
    input: Schema.Struct({ command: Schema.String }),
  }),
);

const codexLine = Json(
  Schema.Struct({
    timestamp: Schema.DateTimeUtcFromString,
    payload: Schema.Struct({
      cwd: Schema.optionalKey(Schema.String),
      /** The input of a tool, as JSON. */
      arguments: Schema.optionalKey(Schema.String),
      /** The input of a tool that takes code. */
      input: Schema.optionalKey(Schema.String),
    }),
  }),
);
const Command = Schema.Union([Schema.String, Schema.Array(Schema.String)]);
const codexInput = Json(
  Schema.Struct({
    command: Schema.optionalKey(Command),
    cmd: Schema.optionalKey(Command),
  }),
);

/** The commands in one line of a session, and the project that it names. */
type ReadLine = (line: string) => Option.Option<{
  readonly at: DateTime.Utc;
  readonly project: string | undefined;
  readonly scripts: ReadonlyArray<string>;
}>;

const readClaude: ReadLine = (line) =>
  claudeLine(line).pipe(
    Option.map(({ timestamp, cwd, message }) => ({
      at: timestamp,
      project: cwd,
      scripts: message.content.flatMap((content) =>
        Option.toArray(claudeCall(content)).map(({ input }) => input.command),
      ),
    })),
  );

const readCodex: ReadLine = (line) =>
  codexLine(line).pipe(
    Option.map(({ timestamp, payload }) => {
      const { command, cmd } = Option.getOrElse(
        codexInput(payload.arguments ?? "{}"),
        () => ({ command: undefined, cmd: undefined }),
      );
      const called = command ?? cmd;
      return {
        at: timestamp,
        project: payload.cwd,
        scripts: [
          ...(called === undefined ? [] : [scriptOf(called)]),
          ...scriptsIn(payload.input ?? ""),
        ],
      };
    }),
  );

/** What is in the history of one agent. */
interface History {
  readonly ran: ReadonlyArray<Ran>;
  /** False if a part of it cannot be read. */
  readonly isWhole: boolean;
}

/** Read a session, which can be a very large file, line by line. */
const sessionIn = Effect.fnUntraced(function* (
  path: string,
  readLine: ReadLine,
  since: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const { mtime } = yield* fs.stat(path);
  if (Option.exists(mtime, (time) => time.getTime() < since)) {
    return [];
  }
  let project = "";
  return yield* fs.stream(path).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runFold(
      (): Array<Ran> => [],
      (ran, line) => {
        const [read] = Option.toArray(readLine(line));
        project = read?.project ?? project;
        const at = read === undefined ? 0 : DateTime.toEpochMillis(read.at);
        if (at >= since) {
          for (const script of read?.scripts ?? []) {
            ran.push({ session: path, project, at, script });
          }
        }
        return ran;
      },
    ),
  );
});

/** Read the sessions in `directory`, which has one file of JSON lines for each. */
const sessionsIn = Effect.fnUntraced(function* (
  directory: string,
  readLine: ReadLine,
  since: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const files = (yield* fs.exists(directory))
    ? yield* fs.readDirectory(directory, { recursive: true })
    : [];
  const [sessions, failures] = yield* Effect.partition(
    files.filter((file) => file.endsWith(".jsonl")),
    (file) => sessionIn(paths.join(directory, file), readLine, since),
    { concurrency: 4 },
  );
  yield* Effect.forEach(failures, (error) => Effect.logDebug(error));
  const history: History = {
    ran: sessions.flat(),
    isWhole: failures.length === 0,
  };
  return history;
});

/** In milliseconds. No date can be later. */
const LAST_DATE = 8_640_000_000_000_000;

/** The two forms of the database of OpenCode: the tables of calls and sessions. */
const OPENCODE = [
  ["part", "session"],
  ["session_part", "session_v2"],
] as const;

const OpenCodeRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      session: Schema.String,
      project: Schema.String,
      at: Schema.Number,
      command: Schema.NullOr(Schema.String),
      code: Schema.NullOr(Schema.String),
    }),
  ),
);

/** Read the database of OpenCode, and leave it as it is. */
const openCodeIn = Effect.fnUntraced(function* (file: string, since: number) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file))) {
    const none: History = { ran: [], isWhole: true };
    return none;
  }
  // A Worker does not have this module.
  const { Database } = yield* Effect.tryPromise({
    try: () => import("bun:sqlite"),
    catch: unreadable,
  });
  const db = yield* Effect.acquireRelease(
    Effect.try({
      try: () => new Database(file, { readonly: true }),
      catch: unreadable,
    }),
    (open) =>
      Effect.sync(() => {
        open.close();
      }),
  );
  const rows = yield* Effect.forEach(OPENCODE, ([calls, sessions]) =>
    Effect.try({
      try: () =>
        db
          .query("SELECT name FROM sqlite_master WHERE name IN (?, ?)")
          .all(calls, sessions).length < 2
          ? undefined
          : db
              .query(
                `SELECT call.session_id AS session, directory AS project,
                 call.time_created AS at,
                 json_extract(data, '$.state.input.command') AS command,
                 json_extract(data, '$.state.input.code') AS code
               FROM ${calls} AS call JOIN ${sessions} AS session
                 ON session.id = call.session_id
               WHERE call.time_created BETWEEN ? AND ${String(LAST_DATE)}
                 AND coalesce(command, code) IS NOT NULL
               ORDER BY call.time_created`,
              )
              .all(since),
      catch: unreadable,
    }),
  );
  const known = rows.filter((found) => found !== undefined);
  if (known.length === 0) {
    return yield* unreadable("Its tables have other names");
  }
  const calls = yield* OpenCodeRows(known.flat());
  const history: History = {
    isWhole: true,
    ran: calls.flatMap(({ command, code, ...ran }) =>
      [...(command === null ? [] : [command]), ...scriptsIn(code ?? "")].map(
        (script): Ran => ({ ...ran, script }),
      ),
    ),
  };
  return history;
}, Effect.scoped);

/** Read the commands that agents ran on this computer from `since`. */
export const readHistory = Effect.fnUntraced(function* (since: number) {
  const paths = yield* Path.Path;
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- it knows the directories of each OS, and the Effect version is pinned
  const directories = UserDirectories.make();
  const home = yield* Effect.orDie(directories.home);
  const claude = paths.join(home, ".claude", "projects");
  const codex = paths.join(home, ".codex", "sessions");
  // It has this directory on each OS.
  const openCode = paths.join(home, ".local/share/opencode/opencode.db");

  const histories = yield* Effect.forEach(
    [
      { agent: "Claude Code", read: sessionsIn(claude, readClaude, since) },
      { agent: "Codex", read: sessionsIn(codex, readCodex, since) },
      { agent: "OpenCode", read: openCodeIn(openCode, since) },
    ],
    ({ agent, read }) =>
      Effect.catch(read, (error) => {
        const none: History = { ran: [], isWhole: false };
        return Effect.logDebug(agent, error).pipe(Effect.as(none));
      }).pipe(Effect.map((history) => ({ agent, ...history }))),
  );
  // A session that goes on in another one can have a copy of its commands.
  const copies = Map.groupBy(
    histories.flatMap(({ ran }) => ran),
    ({ at, script }) => `${String(at)} ${script}`,
  );
  return {
    ran: [...copies.values()].flatMap((same) => same.slice(0, 1)),
    unreadable: histories
      .filter(({ isWhole }) => !isWhole)
      .map(({ agent }) => agent),
  };
});
