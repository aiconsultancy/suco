import { Effect, FileSystem, Path } from "effect";
import {
  formatCommandFailure,
  isManagedLaunchdPlist,
  LAUNCHD_LABEL,
  osError,
  renderLaunchdPlist,
  validateCommand,
  validateEnvironment,
} from "./os-service-types.ts";
import type {
  ExecuteFn,
  OsServiceError,
  OsServiceManager,
  OsServiceResult,
} from "./os-service-types.ts";

interface LaunchdContext {
  readonly fs: FileSystem.FileSystem;
  readonly paths: Path.Path;
  readonly execute: ExecuteFn;
  readonly directory: string;
  readonly path: string;
  readonly logDirectory: string;
  readonly logPath: string;
  readonly environment: Readonly<Record<string, string>> | undefined;
}

interface LaunchctlEntry {
  readonly pid?: number;
  readonly lastExitCode?: number;
}

const mapFsError = (operation: string, fallback: string) =>
  Effect.mapError((error: { readonly message?: string }) =>
    osError("darwin", operation, error.message ?? fallback),
  );

const runCmd = (
  ctx: LaunchdContext,
  operation: string,
  command: string,
  args: ReadonlyArray<string>,
) =>
  ctx.execute(command, args).pipe(
    Effect.mapError(({ command: cmd, reason }) =>
      osError("darwin", operation, reason, cmd),
    ),
    Effect.filterOrFail(
      (ended) => ended.exitCode === 0,
      (ended) =>
        osError(
          "darwin",
          operation,
          formatCommandFailure(
            command,
            args,
            ended.exitCode,
            ended.stdout,
            ended.stderr,
          ),
          [command, ...args].join(" "),
        ),
    ),
  );

const requireAquaSession = (
  ctx: LaunchdContext,
  operation: string,
): Effect.Effect<void, OsServiceError> =>
  runCmd(ctx, operation, "launchctl", ["managername"]).pipe(
    Effect.flatMap(({ stdout }) => {
      const session = stdout.trim();
      return session === "Aqua"
        ? Effect.void
        : Effect.fail(
            osError(
              "darwin",
              operation,
              `macOS LaunchAgent requires the Aqua GUI session; current session is ${session || "unknown"}`,
            ),
          );
    }),
  );

const getDomain = (
  ctx: LaunchdContext,
  operation: string,
): Effect.Effect<string, OsServiceError> =>
  runCmd(ctx, operation, "id", ["-u"]).pipe(
    Effect.flatMap(({ stdout }) => {
      const uid = stdout.trim();
      return /^\d+$/u.test(uid)
        ? Effect.succeed(`gui/${uid}`)
        : Effect.fail(
            osError(
              "darwin",
              operation,
              `Could not determine numeric user id: ${uid}`,
            ),
          );
    }),
  );

const rejectSymlinks = (
  ctx: LaunchdContext,
  operation: string,
  targets: ReadonlyArray<string>,
) =>
  Effect.forEach(
    targets,
    (target) =>
      ctx.fs.readLink(target).pipe(
        Effect.matchEffect({
          onFailure: () => Effect.void,
          onSuccess: () =>
            Effect.fail(
              osError(
                "darwin",
                operation,
                `${target} is a symlink, and Suco does not follow it`,
              ),
            ),
        }),
      ),
    { discard: true },
  );

/** Check case-insensitively because default APFS/HFS+ volumes are case-insensitive. */
const rejectCaseCollision = (
  ctx: LaunchdContext,
  operation: string,
): Effect.Effect<void, OsServiceError> =>
  Effect.gen(function* () {
    const dirExists = yield* ctx.fs
      .exists(ctx.directory)
      .pipe(mapFsError(operation, `Cannot inspect ${ctx.directory}`));
    if (!dirExists) {
      return;
    }
    const entries = yield* ctx.fs
      .readDirectory(ctx.directory)
      .pipe(mapFsError(operation, `Cannot read ${ctx.directory}`));
    const expectedName = ctx.paths.basename(ctx.path);
    const collision = entries.find(
      (name) =>
        name.toLowerCase() === expectedName.toLowerCase() &&
        name !== expectedName,
    );
    if (collision !== undefined) {
      return yield* osError(
        "darwin",
        operation,
        `${ctx.paths.join(ctx.directory, collision)} conflicts with ${expectedName} and is not managed by Suco`,
      );
    }
  });

const readExistingManaged = (
  ctx: LaunchdContext,
  operation: string,
): Effect.Effect<string | undefined, OsServiceError> =>
  Effect.gen(function* () {
    yield* rejectSymlinks(ctx, operation, [ctx.directory, ctx.path]);
    yield* rejectCaseCollision(ctx, operation);
    const exists = yield* ctx.fs
      .exists(ctx.path)
      .pipe(mapFsError(operation, `Cannot inspect ${ctx.path}`));
    if (!exists) {
      return undefined;
    }
    const content = yield* ctx.fs
      .readFileString(ctx.path)
      .pipe(mapFsError(operation, `Cannot read ${ctx.path}`));
    if (!isManagedLaunchdPlist(content)) {
      return yield* osError(
        "darwin",
        operation,
        `${ctx.path} is not a Suco-managed LaunchAgent plist`,
      );
    }
    return content;
  });

const parseLaunchctlList = (
  stdout: string,
  operation: string,
): Effect.Effect<Map<string, LaunchctlEntry>, OsServiceError> => {
  const [head = "", ...rows] = stdout.trimEnd().split("\n");
  if (!/^PID\s+Status\s+Label$/u.test(head)) {
    return Effect.fail(
      osError(
        "darwin",
        operation,
        `Unexpected header from launchctl list: ${head}`,
      ),
    );
  }
  const map = new Map<string, LaunchctlEntry>();
  for (const row of rows) {
    if (row.length === 0) {
      continue;
    }
    const [, pid, code, label] =
      /^(\d+|-)\s+(-?\d+|-)\s+(\S.*)$/u.exec(row) ?? [];
    if (label === undefined) {
      return Effect.fail(
        osError(
          "darwin",
          operation,
          `Unexpected row from launchctl list: ${row}`,
        ),
      );
    }
    map.set(label, {
      ...(pid === "-" ? {} : { pid: Number(pid) }),
      ...(code === "-" ? {} : { lastExitCode: Number(code) }),
    });
  }
  return Effect.succeed(map);
};

const queryList = (ctx: LaunchdContext, operation: string) =>
  runCmd(ctx, operation, "launchctl", ["list"]).pipe(
    Effect.flatMap(({ stdout }) => parseLaunchctlList(stdout, operation)),
  );

const ensureNotDisabled = (
  ctx: LaunchdContext,
  operation: string,
  domain: string,
): Effect.Effect<void, OsServiceError> =>
  runCmd(ctx, operation, "launchctl", ["print-disabled", domain]).pipe(
    Effect.flatMap(({ stdout }) => {
      const segment = stdout.split(`"${LAUNCHD_LABEL}" `)[1] ?? "";
      return /^=> (?:true|disabled)/u.test(segment)
        ? Effect.fail(
            osError(
              "darwin",
              operation,
              `${LAUNCHD_LABEL} is disabled in launchd. Enable it with: launchctl enable ${domain}/${LAUNCHD_LABEL}`,
            ),
          )
        : Effect.void;
    }),
  );

const writeValidatedPlist = (
  ctx: LaunchdContext,
  operation: string,
  content: string,
): Effect.Effect<void, OsServiceError> =>
  Effect.gen(function* () {
    yield* rejectSymlinks(ctx, operation, [ctx.logDirectory, ctx.logPath]);
    yield* ctx.fs
      .makeDirectory(ctx.directory, { recursive: true, mode: 0o700 })
      .pipe(mapFsError(operation, `Cannot create ${ctx.directory}`));
    yield* ctx.fs
      .makeDirectory(ctx.logDirectory, { recursive: true, mode: 0o700 })
      .pipe(mapFsError(operation, `Cannot create ${ctx.logDirectory}`));
    const tempDir = yield* ctx.fs
      .makeTempDirectoryScoped({ directory: ctx.directory })
      .pipe(
        mapFsError(operation, `Cannot create temp dir in ${ctx.directory}`),
      );
    const draft = ctx.paths.join(tempDir, `${LAUNCHD_LABEL}.plist.tmp`);
    yield* ctx.fs
      .writeFileString(draft, content)
      .pipe(mapFsError(operation, `Cannot write ${draft}`));
    yield* runCmd(ctx, operation, "plutil", ["-lint", draft]);
    yield* ctx.fs
      .chmod(draft, 0o600)
      .pipe(mapFsError(operation, `Cannot set permissions on ${draft}`));
    yield* ctx.fs
      .rename(draft, ctx.path)
      .pipe(mapFsError(operation, `Cannot move plist to ${ctx.path}`));
  }).pipe(Effect.scoped);

export const makeLaunchdManager = (ctx: LaunchdContext): OsServiceManager => ({
  platform: "darwin",
  label: LAUNCHD_LABEL,
  path: ctx.path,

  install: (command): Effect.Effect<OsServiceResult, OsServiceError> =>
    Effect.gen(function* () {
      const cmdError = validateCommand("darwin", "install", command);
      if (cmdError !== undefined) {
        return yield* cmdError;
      }
      const envError = validateEnvironment(
        "darwin",
        "install",
        ctx.environment,
      );
      if (envError !== undefined) {
        return yield* envError;
      }
      yield* requireAquaSession(ctx, "install");
      const existing = yield* readExistingManaged(ctx, "install");
      const content = renderLaunchdPlist(command, ctx.logPath, ctx.environment);
      if (existing === content) {
        return { changed: false, path: ctx.path, logPath: ctx.logPath };
      }
      const domain = yield* getDomain(ctx, "install");
      yield* ensureNotDisabled(ctx, "install", domain);
      yield* writeValidatedPlist(ctx, "install", content);
      return { changed: true, path: ctx.path, logPath: ctx.logPath };
    }),

  start: Effect.gen(function* () {
    yield* requireAquaSession(ctx, "start");
    const existing = yield* readExistingManaged(ctx, "start");
    if (existing === undefined) {
      return yield* osError(
        "darwin",
        "start",
        `${ctx.path} is not installed. Run \`suco daemon install\` first`,
      );
    }
    const states = yield* queryList(ctx, "start");
    if (states.has(LAUNCHD_LABEL)) {
      return { changed: false, path: ctx.path, logPath: ctx.logPath };
    }
    const domain = yield* getDomain(ctx, "start");
    yield* ensureNotDisabled(ctx, "start", domain);
    yield* runCmd(ctx, "start", "launchctl", ["bootstrap", domain, ctx.path]);
    return { changed: true, path: ctx.path, logPath: ctx.logPath };
  }),

  stop: Effect.gen(function* () {
    yield* requireAquaSession(ctx, "stop");
    const existing = yield* readExistingManaged(ctx, "stop");
    if (existing === undefined) {
      return { changed: false, path: ctx.path, logPath: ctx.logPath };
    }
    const states = yield* queryList(ctx, "stop");
    if (!states.has(LAUNCHD_LABEL)) {
      return { changed: false, path: ctx.path, logPath: ctx.logPath };
    }
    const domain = yield* getDomain(ctx, "stop");
    yield* runCmd(ctx, "stop", "launchctl", [
      "bootout",
      `${domain}/${LAUNCHD_LABEL}`,
    ]);
    return { changed: true, path: ctx.path, logPath: ctx.logPath };
  }),

  remove: Effect.gen(function* () {
    yield* requireAquaSession(ctx, "remove");
    const existing = yield* readExistingManaged(ctx, "remove");
    const states = yield* queryList(ctx, "remove");
    const isLoaded = states.has(LAUNCHD_LABEL);
    if (existing === undefined && !isLoaded) {
      return { changed: false, path: ctx.path, logPath: ctx.logPath };
    }
    if (isLoaded) {
      const domain = yield* getDomain(ctx, "remove");
      yield* runCmd(ctx, "remove", "launchctl", [
        "bootout",
        `${domain}/${LAUNCHD_LABEL}`,
      ]);
    }
    if (existing !== undefined) {
      yield* ctx.fs
        .remove(ctx.path, { force: true })
        .pipe(mapFsError("remove", `Cannot remove ${ctx.path}`));
    }
    return { changed: true, path: ctx.path, logPath: ctx.logPath };
  }),

  status: Effect.gen(function* () {
    yield* requireAquaSession(ctx, "status");
    const existing = yield* readExistingManaged(ctx, "status");
    const states = yield* queryList(ctx, "status");
    const entry = states.get(LAUNCHD_LABEL);
    return {
      platform: "darwin",
      label: LAUNCHD_LABEL,
      path: ctx.path,
      installed: existing !== undefined,
      enabled: existing !== undefined,
      running: entry?.pid !== undefined,
      linger: "not_applicable",
      ...(entry?.pid === undefined ? {} : { pid: entry.pid }),
      ...(entry?.lastExitCode === undefined
        ? {}
        : { lastExitCode: entry.lastExitCode }),
      logPath: ctx.logPath,
    };
  }),
});
