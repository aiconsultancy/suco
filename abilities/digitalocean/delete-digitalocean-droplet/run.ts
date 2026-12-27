import { Effect } from "effect";
import { makeDigitalOcean } from "../_digitalocean/index.ts";
import { DeleteDigitalOceanDroplet } from "./contract.ts";

export const DeleteDigitalOceanDropletImplementation =
  DeleteDigitalOceanDroplet.implement(
    Effect.map(makeDigitalOcean, (digitalocean) =>
      Effect.fn(function* ({ name, id, timeoutSeconds = 120 }, { secrets }) {
        const api = digitalocean(yield* secrets.DIGITALOCEAN_API_TOKEN);
        const found = yield* api.droplet(id);
        if (found.name !== name) {
          return yield* api.failed(
            `Droplet ${String(id)} has the name ${found.name}, and not ${name}. Nothing has changed`,
          );
        }
        yield* api.remove(id);
        yield* api
          .gone(id)
          .pipe(
            api.inTime(timeoutSeconds),
            api.after(`The delete of droplet ${String(id)} was accepted`),
          );
        return { id, name, deleted: true };
      }),
    ),
  );
