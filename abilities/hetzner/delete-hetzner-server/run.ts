import { Effect } from "effect";
import { makeHetzner } from "../_hetzner/index.ts";
import { DeleteHetznerServer } from "./contract.ts";

export const DeleteHetznerServerImplementation = DeleteHetznerServer.implement(
  Effect.map(makeHetzner, (hetzner) =>
    Effect.fn(function* ({ name, id, timeoutSeconds = 120 }, { secrets }) {
      const api = hetzner(yield* secrets.HETZNER_API_TOKEN);
      const found = yield* api.server(id);
      if (found.name !== name) {
        return yield* api.failed(
          `Server ${String(id)} has the name ${found.name}, and not ${name}. Nothing has changed`,
        );
      }
      yield* api.remove(id);
      yield* api
        .gone(id)
        .pipe(
          api.inTime(timeoutSeconds),
          api.after(`The delete of server ${String(id)} was accepted`),
        );
      return { id, name, deleted: true };
    }),
  ),
);
