import { Effect, FileSystem } from "effect";
import {
  formatCommandFailure,
  isManagedSystemdUnit,
  osError,
  renderSystemdUnit,
  SYSTEMD_UNIT_NAME,
  validateCommand,
  validateEnvironment,
} from "./os-service-types.ts";
import type {
  ExecuteFn,
  LingerState,
  OsServiceError,
  OsServiceManager,
  OsServiceResult,
} from "./os-service-types.ts";

interface SystemdContext {
  readonly fs: FileSystem.FileSystem;
  readonly execute: ExecuteFn;
  readonly directory: string;
  readonly path: string;
  readonly user: string;
  readonly environment: Readonly<Record<string, string>> | undefined;
}

const mapFsError = (operation: string, fallback: string) =>
  Effect.mapError((error: { readonly message?: string }) =>
    osError("linux", operation, error.message ?? fallback),
  );

const runSystemctl = (
  ctx: SystemdContext,
  operation: string,
  args: ReadonlyArray<string>,
) =>
  ctx.execute("systemctl", ["--user", ...args]).pipe(
    Effect.mapError(({ command, reason }) =>
      osError("linux", operation, reason, command),
    ),
    Effect.filterOrFail(
      (ended) => ended.exitCode === 0,
      (ended) =>
        osError(
          "linux",
          operation,
          formatCommandFailure(
            "systemctl",
            ["--user", ...args],
            ended.exitCode,
            ended.stdout,
            ended.stderr,
          ),
          ["systemctl", "--user", ...args].join(" "),
        ),
    ),
  );

const rejectSymlinks = (
  ctx: SystemdContext,
  operation: string,
  pathsToCheck: ReadonlyArray<string>,
) =>
  Effect.forEach(
    pathsToCheck,
    (target) =>
      ctx.fs.readLink(target).pipe(
        Effect.matchEffect({
          onFailure: () => Effect.void,
          onSuccess: () =>
            Effect.fail(
              osError(
                "linux",
                operation,
                `${target} is a symlink, and Suco does not follow it`,
              ),
            ),
        }),
      ),
    { discard: true },
  );

const readExistingManaged = (
  ctx: SystemdContext,
  operation: string,
): Effect.Effect<string | undefined, OsServiceError> =>
  Effect.gen(function* () {
    yield* rejectSymlinks(ctx, operation, [ctx.directory, ctx.path]);
    const exists = yield* ctx.fs
      .exists(ctx.path)
      .pipe(mapFsError(operation, `Cannot inspect ${ctx.path}`));
    if (!exists) {
      return undefined;
    }
    const content = yield* ctx.fs
      .readFileString(ctx.path)
      .pipe(mapFsError(operation, `Cannot read ${ctx.path}`));
    if (!isManagedSystemdUnit(content)) {
      return yield* osError(
        "linux",
        operation,
        `${ctx.path} is not a Suco-managed systemd unit`,
      );
    }
    return content;
  });

const writeAtomicPrivate = (
  ctx: SystemdContext,
  operation: string,
  content: string,
): Effect.Effect<void, OsServiceError> =>
  Effect.gen(function* () {
    yield* ctx.fs
      .makeDirectory(ctx.directory, { recursive: true, mode: 0o700 })
      .pipe(mapFsError(operation, `Cannot create ${ctx.directory}`));
    const tempDir = yield* ctx.fs
      .makeTempDirectoryScoped({ directory: ctx.directory })
      .pipe(
        mapFsError(operation, `Cannot create temp dir in ${ctx.directory}`),
      );
    const draft = `${tempDir}/${SYSTEMD_UNIT_NAME}.tmp`;
    yield* ctx.fs
      .writeFileString(draft, content)
      .pipe(mapFsError(operation, `Cannot write ${draft}`));
    yield* ctx.fs
      .chmod(draft, 0o600)
      .pipe(mapFsError(operation, `Cannot set permissions on ${draft}`));
    yield* ctx.fs
      .rename(draft, ctx.path)
      .pipe(mapFsError(operation, `Cannot move unit to ${ctx.path}`));
  }).pipe(Effect.scoped);

const queryEnabled = (ctx: SystemdContext): Effect.Effect<boolean> =>
  ctx.execute("systemctl", ["--user", "is-enabled", SYSTEMD_UNIT_NAME]).pipe(
    Effect.map(
      ({ exitCode, stdout }) => exitCode === 0 && stdout.trim() === "enabled",
    ),
    Effect.orElseSucceed(() => false),
  );

const parseShowOutput = (
  stdout: string,
): { readonly activeState?: string; readonly mainPid?: number } => {
  const fields = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const idx = line.indexOf("=");
    if (idx > 0) {
      fields.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
    }
  }
  const activeState = fields.get("ActiveState");
  const rawPid = fields.get("MainPID");
  const pidNum = rawPid === undefined ? Number.NaN : Number(rawPid);
  const mainPid = Number.isInteger(pidNum) && pidNum > 0 ? pidNum : undefined;
  return {
    ...(activeState === undefined ? {} : { activeState }),
    ...(mainPid === undefined ? {} : { mainPid }),
  };
};

const queryActive = (ctx: SystemdContext, operation: string) =>
  ctx
    .execute("systemctl", [
      "--user",
      "show",
      SYSTEMD_UNIT_NAME,
      "-p",
      "ActiveState",
      "-p",
      "MainPID",
    ])
    .pipe(
      Effect.mapError(({ command, reason }) =>
        osError("linux", operation, reason, command),
      ),
      Effect.flatMap((ended) =>
        ended.exitCode === 0
          ? Effect.succeed(parseShowOutput(ended.stdout))
          : Effect.fail(
              osError(
                "linux",
                operation,
                formatCommandFailure(
                  "systemctl",
                  [
                    "--user",
                    "show",
                    SYSTEMD_UNIT_NAME,
                    "-p",
                    "ActiveState",
                    "-p",
                    "MainPID",
                  ],
                  ended.exitCode,
                  ended.stdout,
                  ended.stderr,
                ),
              ),
            ),
      ),
    );

/** Read-only query of account lingering; never modifies system settings. */
const queryLinger = (ctx: SystemdContext): Effect.Effect<LingerState> => {
  if (ctx.user.length === 0) {
    return Effect.succeed("unknown");
  }
  return ctx
    .execute("loginctl", ["show-user", ctx.user, "-p", "Linger", "--value"])
    .pipe(
      Effect.map(({ exitCode, stdout }) => {
        if (exitCode !== 0) {
          return "unknown" as const;
        }
        const value = stdout.trim().toLowerCase();
        if (value === "yes") {
          return "enabled" as const;
        }
        if (value === "no") {
          return "disabled" as const;
        }
        return "unknown" as const;
      }),
      Effect.orElseSucceed(() => "unknown" as const),
    );
};

export const makeSystemdManager = (ctx: SystemdContext): OsServiceManager => ({
  platform: "linux",
  label: SYSTEMD_UNIT_NAME,
  path: ctx.path,

  install: (command): Effect.Effect<OsServiceResult, OsServiceError> =>
    Effect.gen(function* () {
      const cmdError = validateCommand("linux", "install", command);
      if (cmdError !== undefined) {
        return yield* cmdError;
      }
      const envError = validateEnvironment("linux", "install", ctx.environment);
      if (envError !== undefined) {
        return yield* envError;
      }
      const existing = yield* readExistingManaged(ctx, "install");
      const content = renderSystemdUnit(command, ctx.environment);
      const fileChanged = existing !== content;
      const alreadyEnabled = fileChanged ? false : yield* queryEnabled(ctx);
      if (!fileChanged && alreadyEnabled) {
        return { changed: false, path: ctx.path };
      }
      if (fileChanged) {
        yield* writeAtomicPrivate(ctx, "install", content);
        yield* runSystemctl(ctx, "install", ["daemon-reload"]);
      }
      yield* runSystemctl(ctx, "install", ["enable", SYSTEMD_UNIT_NAME]);
      return { changed: true, path: ctx.path };
    }),

  start: Effect.gen(function* () {
    const existing = yield* readExistingManaged(ctx, "start");
    if (existing === undefined) {
      return yield* osError(
        "linux",
        "start",
        `${ctx.path} is not installed. Run \`suco daemon install\` first`,
      );
    }
    const { activeState } = yield* queryActive(ctx, "start");
    if (activeState === "active") {
      return { changed: false, path: ctx.path };
    }
    yield* runSystemctl(ctx, "start", ["start", SYSTEMD_UNIT_NAME]);
    return { changed: true, path: ctx.path };
  }),

  stop: Effect.gen(function* () {
    const existing = yield* readExistingManaged(ctx, "stop");
    if (existing === undefined) {
      return { changed: false, path: ctx.path };
    }
    const { activeState } = yield* queryActive(ctx, "stop");
    if (activeState === "inactive" || activeState === "failed") {
      return { changed: false, path: ctx.path };
    }
    yield* runSystemctl(ctx, "stop", ["stop", SYSTEMD_UNIT_NAME]);
    return { changed: true, path: ctx.path };
  }),

  remove: Effect.gen(function* () {
    const existing = yield* readExistingManaged(ctx, "remove");
    if (existing === undefined) {
      return { changed: false, path: ctx.path };
    }
    const { activeState } = yield* queryActive(ctx, "remove");
    if (activeState === "active" || activeState === "activating") {
      yield* runSystemctl(ctx, "remove", ["stop", SYSTEMD_UNIT_NAME]);
    }
    const enabled = yield* queryEnabled(ctx);
    if (enabled) {
      yield* runSystemctl(ctx, "remove", ["disable", SYSTEMD_UNIT_NAME]);
    }
    yield* ctx.fs
      .remove(ctx.path, { force: true })
      .pipe(mapFsError("remove", `Cannot remove ${ctx.path}`));
    yield* runSystemctl(ctx, "remove", ["daemon-reload"]);
    return { changed: true, path: ctx.path };
  }),

  status: Effect.gen(function* () {
    const existing = yield* readExistingManaged(ctx, "status");
    const linger = yield* queryLinger(ctx);
    if (existing === undefined) {
      return {
        platform: "linux",
        label: SYSTEMD_UNIT_NAME,
        path: ctx.path,
        installed: false,
        enabled: false,
        running: false,
        linger,
      };
    }
    const [enabled, show] = yield* Effect.all([
      queryEnabled(ctx),
      queryActive(ctx, "status"),
    ]);
    return {
      platform: "linux",
      label: SYSTEMD_UNIT_NAME,
      path: ctx.path,
      installed: true,
      enabled,
      running: show.activeState === "active",
      linger,
      ...(show.mainPid === undefined ? {} : { pid: show.mainPid }),
      ...(show.activeState === undefined ? {} : { state: show.activeState }),
    };
  }),
});
