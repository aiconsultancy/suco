import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import { Cause, Effect, Logger, Runtime } from "effect";
import { cli } from "./cli.ts";
import { appLayer } from "./layer.ts";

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
    cli.pipe(Effect.provide(appLayer), Effect.tapCause(reportToStderr)),
    { disableErrorReporting: true },
  );
