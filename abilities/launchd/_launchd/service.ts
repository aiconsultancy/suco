import { homedir } from "node:os";
import { Config, Effect, FileSystem, Path, Schedule, Schema } from "effect";
import { makeRun } from "suco/commands";
import { orRefuse, orUnknown, refuse } from "./errors.ts";

/** The definition of a service, with types for the keys that Suco reads. */
const Definition = Schema.StructWithRest(
  Schema.Struct({
    Label: Schema.String,
    Program: Schema.optionalKey(Schema.String),
    ProgramArguments: Schema.String.pipe(Schema.Array, Schema.optionalKey),
    StandardOutPath: Schema.optionalKey(Schema.String),
    StandardErrorPath: Schema.optionalKey(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
const decode = Schema.decodeEffect(Schema.fromJsonString(Definition));

/** A definition of the user, or why Suco cannot read it. */
interface Found {
  readonly file: string;
  readonly label: string;
  readonly definition?: typeof Definition.Type;
  readonly problem?: string;
}

/** Make what an ability needs to work with the services of the user. */
export const makeLaunchd = Effect.gen(function* () {
  const runForever = yield* makeRun;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const home = yield* Config.String("HOME").pipe(Config.withDefault(homedir()));
  const directory = paths.join(home, "Library/LaunchAgents");

  const run = (program: string, ...args: ReadonlyArray<string>) =>
    runForever(program, ...args).pipe(
      Effect.mapError(({ reason }) => refuse(`${program}: ${reason}`)),
      Effect.timeout("1 minute"),
    );

  /** `plutil` cannot make JSON of a date or of data. */
  const read = (file: string) =>
    run("plutil", "-convert", "json", "-o", "-", file).pipe(
      Effect.flatMap(decode),
      Effect.map((definition) => ({ label: definition.Label, definition })),
      Effect.catch(({ message: problem }) =>
        // By convention, the file has the name of the service.
        Effect.succeed({ label: paths.basename(file, ".plist"), problem }),
      ),
      Effect.map((found): Found => ({ file, ...found })),
    );

  /** The definitions of the user. In another session, `launchctl list` can have other services. */
  const readAll = Effect.gen(function* () {
    const session = yield* run("launchctl", "managername").pipe(
      Effect.catch(({ message }) => Effect.succeed(message)),
    );
    if (session.trim() !== "Aqua") {
      return yield* refuse(
        `This needs a Mac, and the session of the user at its screen, such as Terminal. Here it is: ${session.trim()}`,
      );
    }
    const isThere = yield* fs.exists(directory);
    const names = isThere ? yield* fs.readDirectory(directory) : [];
    return yield* Effect.forEach(
      names.filter((name) => /\.plist$/iu.test(name)).toSorted(),
      (name) => read(paths.join(directory, name)),
      { concurrency: 4 },
    );
  }).pipe(orRefuse);

  /**
   * What launchd has. Apple keeps the columns of `launchctl list` as they are, and says that nobody
   * must read the output of `launchctl print`.
   */
  const list = Effect.gen(function* () {
    const output = yield* run("launchctl", "list");
    const [head = "", ...rows] = output.trimEnd().split("\n");
    const unknown = (line: string) =>
      refuse(`Suco does not know this line of launchctl list: ${line}`);
    if (!/^PID\s+Status\s+Label$/u.test(head)) {
      return yield* unknown(head);
    }
    const states = yield* Effect.forEach(rows, (row) => {
      const [, pid, code, label] =
        /^(\d+|-)\s+(-?\d+|-)\s+(\S.*)$/u.exec(row) ?? [];
      const state = {
        ...(pid === "-" ? {} : { pid: Number(pid) }),
        ...(code === "-" ? {} : { lastExitCode: Number(code) }),
      };
      return label === undefined
        ? unknown(row)
        : Effect.succeed([label, state] as const);
    });
    return new Map(states);
  }).pipe(orRefuse);

  /** Find a service that Suco made, or the place for a new one, and what can change it. */
  const find = Effect.fnUntraced(function* (label: string) {
    const file = paths.join(directory, `${label}.plist`);
    // The disk of a Mac usually does not tell capital letters from small ones.
    const old = (yield* readAll).find(
      (one) => one.file.toLowerCase() === file.toLowerCase(),
    );
    if (old && (old.file !== file || old.label !== label)) {
      return yield* refuse(
        `${old.file} is not from Suco. It has another label or name`,
      );
    }
    for (const path of [directory, file]) {
      if (yield* Effect.isSuccess(fs.readLink(path))) {
        return yield* refuse(`${path} is a link, and Suco does not follow it`);
      }
    }
    const isLoaded = (yield* list).has(label);
    const domain = `gui/${(yield* run("id", "-u")).trim()}`;
    /** Fails if launchd does not have the service, or if it still has it. */
    const check = (has: boolean) =>
      Effect.filterOrFail(
        list,
        (states) => states.has(label) === has,
        () => refuse(`launchctl list: it is ${has ? "not" : "still"} there`),
      );
    /** Fails with `LaunchdFailed` only if launchd did not take the definition. */
    const load = run("launchctl", "bootstrap", domain, file).pipe(
      // Launchd can still do it, so look at the list.
      Effect.catchTag("TimeoutError", () => Effect.void),
      Effect.andThen(
        check(true).pipe(
          orUnknown(`Launchd can have ${file} now. Look if it runs`),
        ),
      ),
    );
    // Launchd asks the program to end, and that can take longer than `bootout`.
    const unload = run("launchctl", "bootout", `${domain}/${label}`).pipe(
      Effect.andThen(
        Effect.retry(check(false), {
          schedule: Schedule.spaced("500 millis"),
          times: 20,
        }),
      ),
      orUnknown(`Look if ${label} still runs. Its definition is as it was`),
      Effect.when(Effect.succeed(isLoaded)),
    );
    const logFile = paths.join(home, "Library/Logs", `${label}.log`);
    return {
      check,
      directory,
      domain,
      file,
      isLoaded,
      load,
      logFile,
      old,
      unload,
    };
  }, orRefuse);

  return { find, list, readAll, run };
});
