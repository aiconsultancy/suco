import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import { Cause, Effect, Layer, Logger, Runtime } from "effect";
import { cli } from "./cli.ts";
import { hostLayer } from "./layer.ts";
import { telemetryLayer } from "./telemetry.ts";

/** The runtime reports to stdout, which carries only results and MCP messages. */
const reportToStderr = (cause: Cause.Cause<unknown>) => {
  const report =
    !Cause.hasInterruptsOnly(cause) &&
    cause.pipe(Cause.squash, Runtime.getErrorReported);
  return report
    ? Effect.logError(cause).pipe(
        Effect.provideService(Logger.LogToStderr, true),
      )
    : Effect.void;
};

export const start = () =>
  BunRuntime.runMain(
    cli.pipe(
      Effect.provide(telemetryLayer.pipe(Layer.provideMerge(hostLayer))),
      Effect.tapCause(reportToStderr),
    ),
    { disableErrorReporting: true },
  );
