import { Effect, Option, Stream } from "effect";
import { makeHetzner, serverOf } from "../_hetzner/index.ts";
import { EnsureHetznerServer } from "./contract.ts";

export const EnsureHetznerServerImplementation = EnsureHetznerServer.implement(
  Effect.map(makeHetzner, (hetzner) =>
    Effect.fn(function* (
      { name, serverType, sshKeys, userData, timeoutSeconds = 300, ...given },
      { secrets },
    ) {
      const api = hetzner(yield* secrets.HETZNER_API_TOKEN);
      // In a project, a name is there one time only.
      const found = yield* api.list({ name }).pipe(
        Stream.filter((one) => one.name === name),
        Stream.runHead,
      );
      if (Option.isSome(found)) {
        const server = yield* api
          .ready(found.value.id)
          .pipe(api.inTime(timeoutSeconds));
        return {
          server: serverOf(server),
          changed: false,
          typeMatches: server.server_type.name === serverType,
        };
      }
      const made = yield* api.create({
        ...given,
        name,
        server_type: serverType,
        ssh_keys: sshKeys,
        user_data: userData,
      });
      const { id } = made.server;
      const server = yield* Effect.forEach(
        [made.action, ...made.next_actions],
        (action) => api.done(action.id),
      ).pipe(
        Effect.andThen(api.ready(id)),
        api.inTime(timeoutSeconds),
        api.after(`Server ${String(id)} was created`),
      );
      return { server: serverOf(server), changed: true, typeMatches: true };
    }),
  ),
);
