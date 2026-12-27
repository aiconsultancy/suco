import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import { Cause, Config, Effect, Layer, Logger, Runtime } from "effect";
import { cli } from "./cli.ts";
import { hostLayer } from "./layer.ts";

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

/** To load OpenTelemetry takes time, and without one of these variables it sends nothing. */
const telemetryLayer = Config.String("OTEL_TRACES_EXPORTER").pipe(
  Config.orElse(() => Config.String("OTEL_LOGS_EXPORTER")),
  Effect.andThen(Effect.promise(() => import("./telemetry.ts"))),
  Effect.map((module) => module.telemetryLayer),
  Effect.orElseSucceed(() => Layer.empty),
  Layer.unwrap,
);

export const start = () =>
  BunRuntime.runMain(
    cli.pipe(
      Effect.provide(telemetryLayer.pipe(Layer.provideMerge(hostLayer))),
      Effect.tapCause(reportToStderr),
    ),
    { disableErrorReporting: true },
  );
