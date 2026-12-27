import { Effect } from "effect";
import { makeRead, makeWrite, resource } from "../_kubernetes/service.ts";
import { RestartKubernetesWorkload } from "./contract.ts";

export const RestartKubernetesWorkloadImplementation =
  RestartKubernetesWorkload.implement(
    Effect.gen(function* () {
      const read = yield* makeRead;
      const write = yield* makeWrite;

      return Effect.fn(function* ({ kind, name, waitSeconds = 60, ...scope }) {
        const workload = resource(kind, name);
        yield* write(scope)(["rollout", "restart", workload]);
        return yield* read(scope)(
          ["rollout", "status", workload, `--timeout=${String(waitSeconds)}s`],
          waitSeconds + 15,
        ).pipe(
          Effect.match({
            onSuccess: () => ({ ready: true }),
            onFailure: ({ reason }) => ({ ready: false, reason }),
          }),
        );
      });
    }),
  );
