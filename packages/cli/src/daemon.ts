import { parse, resolve } from "node:path";
import { Config, Effect, Option, Schema } from "effect";
import {
  buildDaemonCommand,
  type IpcRequest,
  makeOsServiceManager,
  resolveDaemonPaths,
  resolveSocketPath,
  sendIpcRequest,
} from "suco/daemon";
import * as Library from "suco/library";
import { defaultDirectory } from "./layer.ts";

export const listServices = Effect.gen(function* () {
  const { servicesDir } = yield* resolveDaemonPaths();
  return yield* Library.listServices(servicesDir);
});

export const addService = Effect.fnUntraced(function* (
  source: string,
  name: string,
) {
  const { servicesDir } = yield* resolveDaemonPaths();
  return yield* Library.addService({ servicesDir, source, name }).pipe(
    Effect.scoped,
  );
});

class DaemonCommandFailed extends Schema.TaggedError<DaemonCommandFailed>()(
  "DaemonCommandFailed",
  { code: Schema.String, message: Schema.String },
) {}

const socket = Effect.gen(function* () {
  const data = Option.getOrUndefined(
    yield* Config.String("SUCO_DATA").pipe(Config.option),
  );
  const directory =
    data === undefined || data === "memory" ? yield* defaultDirectory : data;
  return yield* resolveSocketPath(directory);
});

const request = Effect.fnUntraced(function* (command: IpcRequest) {
  const response = yield* sendIpcRequest(command, {
    socketPath: yield* socket,
    timeout: "35 seconds",
  });
  if (!response.ok) {
    return yield* DaemonCommandFailed.make(response.error);
  }
  const result = response.result;
  if (result.type === "stop" && (!result.stopped || result.timedOut)) {
    return yield* DaemonCommandFailed.make({
      code: "shutdown_incomplete",
      message: result.reason ?? "Daemon cleanup did not finish.",
    });
  }
  return result;
});

export const cancel = (runId: string) => request({ type: "cancel", runId });

type Action =
  | "install"
  | "start"
  | "stop"
  | "remove"
  | "restart"
  | "status"
  | "runs"
  | "run";

export const manage = Effect.fnUntraced(function* (
  action: Action,
  config?: string,
) {
  if (action === "restart" || action === "runs") {
    return yield* request({ type: action === "restart" ? "reload" : "runs" });
  }
  if (action === "run") {
    const { foreground } = yield* Effect.promise(
      () => import("./foreground.ts"),
    );
    return yield* foreground(yield* resolveDaemonPaths(config), yield* socket);
  }
  const environment: Record<string, string> = {};
  if (action === "install") {
    for (const name of ["XDG_CONFIG_HOME", "XDG_STATE_HOME", "SUCO_DATA"]) {
      const value = yield* Config.String(name).pipe(Config.option);
      if (Option.isSome(value) && value.value.startsWith("/")) {
        environment[name] = value.value;
      }
    }
  }
  const manager = yield* makeOsServiceManager({ environment });
  if (action === "stop" && !(yield* manager.status).running) {
    const stopped = yield* request({ type: "stop" }).pipe(
      Effect.catchTag("IpcUnavailable", () => Effect.succeed(null)),
    );
    if (stopped !== null) {
      return stopped;
    }
  }
  if (action === "install") {
    const root = resolve(import.meta.dir, "../../..");
    const command = buildDaemonCommand({
      executable: process.execPath,
      entrypoint:
        root === parse(root).root
          ? undefined
          : resolve(import.meta.dir, "main.ts"),
      configPath: (yield* resolveDaemonPaths(config)).configPath,
    });
    return yield* manager.install(command);
  }
  if (action === "status") {
    const running = yield* request({ type: "status" }).pipe(
      Effect.catchTag("IpcUnavailable", () => Effect.succeed(null)),
    );
    const status = yield* manager.status;
    return { ...status, running: running !== null, daemon: running };
  }
  return yield* manager[action];
});
