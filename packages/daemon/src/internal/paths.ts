import { Config, Effect, Option, Path, Schema } from "effect";

/** The maximum byte length of a Unix socket path (`sun_path`) on macOS/Linux. */
export const MAX_SOCKET_PATH_BYTES = 104;

/** Failed to resolve or validate a daemon path. */
export class DaemonPathInvalid extends Schema.TaggedError<DaemonPathInvalid>()(
  "DaemonPathInvalid",
  {
    path: Schema.String,
    reason: Schema.String,
  },
) {}

/** Resolved XDG configuration and service discovery paths for the daemon. */
export interface DaemonPaths {
  readonly configDir: string;
  readonly configPath: string;
  readonly servicesDir: string;
}

const isAbsolute = (value: string) => value.startsWith("/");

/**
 * Resolve the XDG config directory on both Linux and macOS:
 * use the suco directory under `XDG_CONFIG_HOME` when it is an absolute path,
 * otherwise `~/.config/suco`.
 */
export const resolveConfigDir = Effect.fnUntraced(function* () {
  const path = yield* Path.Path;
  const xdgConfigHome = Option.getOrUndefined(
    yield* Config.String("XDG_CONFIG_HOME").pipe(Config.option),
  );
  if (xdgConfigHome !== undefined && isAbsolute(xdgConfigHome)) {
    return path.join(xdgConfigHome, "suco");
  }
  const home = Option.getOrUndefined(
    yield* Config.String("HOME").pipe(Config.option),
  );
  if (home === undefined || !isAbsolute(home)) {
    return yield* DaemonPathInvalid.make({
      path: home ?? "",
      reason:
        "HOME must be an absolute path when XDG_CONFIG_HOME is unset or relative.",
    });
  }
  return path.join(home, ".config", "suco");
});

/**
 * Resolve daemon config and service discovery paths.
 * Overriding the config file path does not change `servicesDir`.
 */
export const resolveDaemonPaths = Effect.fnUntraced(function* (
  configOverride?: string,
) {
  const path = yield* Path.Path;
  const configDir = yield* resolveConfigDir();
  const configPath =
    configOverride === undefined
      ? path.join(configDir, "daemon.yaml")
      : path.resolve(configOverride);
  const servicesDir = path.join(configDir, "services");
  return { configDir, configPath, servicesDir } satisfies DaemonPaths;
});

/** Resolve the private Unix socket path inside the given state directory. */
export const resolveSocketPath = Effect.fnUntraced(function* (
  stateDir: string,
): Effect.fn.Return<string, DaemonPathInvalid, Path.Path> {
  const path = yield* Path.Path;
  const socketPath = path.join(path.resolve(stateDir), "daemon.sock");
  const byteLength = new TextEncoder().encode(socketPath).byteLength;
  if (byteLength >= MAX_SOCKET_PATH_BYTES) {
    return yield* DaemonPathInvalid.make({
      path: socketPath,
      reason: `Unix socket path is ${byteLength} bytes, exceeding the ${MAX_SOCKET_PATH_BYTES - 1}-byte limit. Set SUCO_DATA or --socket to a shorter path.`,
    });
  }
  return socketPath;
});

/** Resolve the entry file for an external service under `<servicesDir>/<name>/service.ts`. */
export const resolveServiceEntry = Effect.fnUntraced(function* (
  servicesDir: string,
  name: string,
): Effect.fn.Return<string, DaemonPathInvalid, Path.Path> {
  const path = yield* Path.Path;
  if (name === "cron") {
    return yield* DaemonPathInvalid.make({
      path: name,
      reason: 'Service name "cron" is reserved for the built-in service.',
    });
  }
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(name)) {
    return yield* DaemonPathInvalid.make({
      path: name,
      reason: `Invalid service name "${name}".`,
    });
  }
  return path.join(servicesDir, name, "service.ts");
});
