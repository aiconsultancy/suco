import { homedir } from "node:os";
import { Config, Effect, FileSystem, Path } from "effect";
import { makeExecute } from "suco/commands";
import { makeLaunchdManager } from "./os-service-launchd.ts";
import { makeSystemdManager } from "./os-service-systemd.ts";
import {
  buildDaemonCommand,
  escapeSystemdArg,
  escapeSystemdEnv,
  escapeXml,
  LAUNCHD_LABEL,
  LAUNCHD_MARKER,
  LAUNCHD_PLIST_NAME,
  osError,
  OsServiceError,
  renderLaunchdPlist,
  renderSystemdUnit,
  SYSTEMD_MARKER,
  SYSTEMD_UNIT_NAME,
} from "./os-service-types.ts";
import type {
  DaemonCommandOptions,
  LingerState,
  OsPlatform,
  OsServiceManager,
  OsServiceOptions,
  OsServiceResult,
  OsServiceStatus,
} from "./os-service-types.ts";

export {
  buildDaemonCommand,
  escapeSystemdArg,
  escapeSystemdEnv,
  escapeXml,
  LAUNCHD_LABEL,
  LAUNCHD_MARKER,
  LAUNCHD_PLIST_NAME,
  OsServiceError,
  renderLaunchdPlist,
  renderSystemdUnit,
  SYSTEMD_MARKER,
  SYSTEMD_UNIT_NAME,
};
export type {
  DaemonCommandOptions,
  LingerState,
  OsPlatform,
  OsServiceManager,
  OsServiceOptions,
  OsServiceResult,
  OsServiceStatus,
};

const resolveConfigHome = (
  paths: Path.Path,
  home: string,
  xdgConfigHome: string | undefined,
): string =>
  xdgConfigHome !== undefined && paths.isAbsolute(xdgConfigHome)
    ? xdgConfigHome
    : paths.join(home, ".config");

const readConfigOption = (name: string): Effect.Effect<string | undefined> =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Effect.map((value) => (value.length > 0 ? value : undefined)),
    Effect.orElseSucceed(() => undefined),
  );

/**
 * Create a platform-specific OS service manager for the current user.
 * Uses `makeExecute` (`ChildProcessSpawner`), `FileSystem`, and `Path`,
 * so tests can run completely isolated with mocked spawners and temp directories.
 * Rejects platforms other than `linux` and `darwin` explicitly.
 */
export const makeOsServiceManager = Effect.fnUntraced(function* (
  options: OsServiceOptions = {},
) {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux" && platform !== "darwin") {
    return yield* osError(
      platform,
      "init",
      `Unsupported platform for daemon service management: ${platform}. Only linux and darwin are supported`,
    );
  }

  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const execute = yield* makeExecute;
  const home = options.home ?? (yield* readConfigOption("HOME")) ?? homedir();

  if (platform === "linux") {
    const xdg =
      options.xdgConfigHome ?? (yield* readConfigOption("XDG_CONFIG_HOME"));
    const user = options.user ?? (yield* readConfigOption("USER")) ?? "";
    const directory = paths.join(
      resolveConfigHome(paths, home, xdg),
      "systemd",
      "user",
    );
    return makeSystemdManager({
      fs,
      execute,
      directory,
      path: paths.join(directory, SYSTEMD_UNIT_NAME),
      user,
      environment: options.environment,
    });
  }

  const directory = paths.join(home, "Library", "LaunchAgents");
  const logDirectory = paths.join(home, "Library", "Logs");
  return makeLaunchdManager({
    fs,
    paths,
    execute,
    directory,
    path: paths.join(directory, LAUNCHD_PLIST_NAME),
    logDirectory,
    logPath: paths.join(logDirectory, `${LAUNCHD_LABEL}.log`),
    environment: options.environment,
  });
});
