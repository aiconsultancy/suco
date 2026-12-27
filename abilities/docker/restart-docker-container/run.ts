import { Effect, Schema } from "effect";
import { makeAskHosts } from "suco/hosts";
import { Container, containersIn, shellFor } from "../_docker/index.ts";
import { RestartDockerContainer } from "./contract.ts";

const Two = Schema.decodeUnknownEffect(Schema.Tuple([Container, Container]));

const read = Effect.fnUntraced(function* (stdout: string) {
  const [first, last] = yield* Two(yield* containersIn(stdout));
  return {
    container: last,
    // Docker can start it again and again.
    stayedUp: last.state === "running" && last.startedAt === first.startedAt,
  };
});

export const RestartDockerContainerImplementation =
  RestartDockerContainer.implement(
    Effect.map(
      makeAskHosts,
      (ask) =>
        ({ container, observeSeconds = 5, ...given }) =>
          ask({
            ...given,
            script: `${shellFor(container)}
docker container restart --timeout 10 -- '${container}' >/dev/null
inspect '${container}'
sleep ${String(observeSeconds)}
inspect '${container}'
`,
            timeoutSeconds: 65,
            read,
          }),
    ),
  );
