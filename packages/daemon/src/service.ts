import { Context, Effect, Layer } from "effect";
import type {
  IpcErrorBody,
  IpcHandler,
  IpcRequest,
  IpcResult,
} from "./internal/ipc.ts";
import {
  type DaemonSupervisor,
  type DaemonSupervisorOptions,
  makeDaemonSupervisor,
} from "./internal/supervisor.ts";

export {
  DaemonConfigSource,
  DaemonServiceLoader,
  DaemonTargetResolver,
  type GenerationTargets,
  type LoadedEventService,
} from "./internal/dispatch.ts";
export type {
  DaemonStatusSnapshot,
  DaemonSupervisor,
  DaemonSupervisorOptions,
  ReloadResult,
  StopResult,
} from "./internal/supervisor.ts";

/** Options for bridging `DaemonSupervisor` to the local Unix-socket IPC server. */
export interface DaemonIpcHandlerOptions {
  /** Optional callback invoked after an IPC `stop` request completes (e.g. to release foreground wait). */
  readonly onStop?: Effect.Effect<void> | undefined;
}

/**
 * Create a scoped `DaemonSupervisor` and register automatic graceful shutdown
 * when the surrounding `Scope` closes.
 */
export const makeDaemonRuntime = Effect.fn("DaemonRuntime.make")(function* (
  options: DaemonSupervisorOptions = {},
) {
  const supervisor = yield* makeDaemonSupervisor(options);
  yield* Effect.addFinalizer(() => supervisor.stop.pipe(Effect.asVoid));
  return supervisor;
});

/**
 * Build an `IpcHandler` forwarding control requests (`status`, `runs`, `cancel`,
 * `reload`, `stop`) directly to a running `DaemonSupervisor`.
 */
export const makeIpcHandler =
  (
    runtime: DaemonSupervisor,
    options: DaemonIpcHandlerOptions = {},
  ): IpcHandler =>
  (request: IpcRequest): Effect.Effect<IpcResult, IpcErrorBody> => {
    switch (request.type) {
      case "status":
        return runtime.status.pipe(
          Effect.map((snapshot): IpcResult => ({
            type: "status",
            pid: snapshot.pid,
            startedAt: snapshot.startedAt,
            services: snapshot.services.map((service) => ({
              name: service.name,
              type: service.service,
              state: service.state,
              reason: service.error ?? null,
            })),
            activeRuns: snapshot.activeRuns.map((run) => ({
              runId: run.runId,
              startedAt: run.startedAt,
              service: run.service,
              trigger: run.trigger,
              target: run.target,
            })),
          })),
        );
      case "runs":
        return runtime.runs.pipe(
          Effect.map((runs): IpcResult => ({
            type: "runs",
            runs: runs.map((run) => ({
              runId: run.runId,
              startedAt: run.startedAt,
              service: run.service,
              trigger: run.trigger,
              target: run.target,
            })),
          })),
        );
      case "cancel":
        return runtime.cancel(request.runId).pipe(
          Effect.map((result): IpcResult => ({
            type: "cancel",
            runId: result.runId,
            status: result.status,
          })),
        );
      case "reload":
        return runtime.reload.pipe(
          Effect.map((result): IpcResult => ({
            type: "reload",
            reloaded: result.reloaded,
            generation: result.generation,
          })),
          Effect.mapError((error): IpcErrorBody => ({
            code: "reload_failed",
            message: error.problems.join("; "),
          })),
        );
      case "stop":
        return runtime.stop.pipe(
          Effect.tap((result) =>
            !result.stopped || result.timedOut || options.onStop === undefined
              ? Effect.void
              : Effect.forkDetach(
                  Effect.yieldNow.pipe(Effect.andThen(options.onStop)),
                ),
          ),
          Effect.map((result): IpcResult => ({
            type: "stop",
            stopped: result.stopped,
            timedOut: result.timedOut,
            ...(result.reason === undefined ? {} : { reason: result.reason }),
          })),
        );
    }
  };

/** Effect service exposing the live daemon supervisor to CLI commands and IPC servers. */
export class DaemonRuntime extends Context.Service<
  DaemonRuntime,
  DaemonSupervisor
>()("suco/packages/daemon/src/service/DaemonRuntime") {
  /** Build a scoped `DaemonRuntime` Layer backed by `DaemonConfigSource`, `DaemonServiceLoader`, and `DaemonTargetResolver`. */
  static readonly layer = (options: DaemonSupervisorOptions = {}) =>
    Layer.effect(
      DaemonRuntime,
      makeDaemonRuntime(options).pipe(Effect.map(DaemonRuntime.of)),
    );
}
