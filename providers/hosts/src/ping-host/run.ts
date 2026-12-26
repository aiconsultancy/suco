import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { PingHost, PingUnavailable } from "./contract.ts";

export const PingHostImplementation = PingHost.implement(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    return ({ host }) =>
      spawner.exitCode(ChildProcess.make("ping", ["-c", "1", host])).pipe(
        Effect.map((code) => ({ host, reachable: code === 0 })),
        Effect.timeoutOrElse({
          duration: "2 seconds",
          orElse: () => Effect.succeed({ host, reachable: false }),
        }),
        Effect.mapError((cause) =>
          PingUnavailable.make({ reason: cause.reason._tag }),
        ),
      );
  }),
);
