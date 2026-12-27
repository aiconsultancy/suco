import { Array, Effect, Stream } from "effect";
import { dropletOf, makeDigitalOcean } from "../_digitalocean/index.ts";
import {
  DigitalOceanNameConflict,
  EnsureDigitalOceanDroplet,
} from "./contract.ts";

const conflict = (name: string, ids: ReadonlyArray<number>) =>
  DigitalOceanNameConflict.make({
    ids,
    reason: `More than one droplet has the name ${name}. Nothing was deleted`,
  });

export const EnsureDigitalOceanDropletImplementation =
  EnsureDigitalOceanDroplet.implement(
    Effect.map(makeDigitalOcean, (digitalocean) =>
      Effect.fn(function* (
        { name, size, sshKeys, userData, timeoutSeconds = 300, ...given },
        { secrets },
      ) {
        const api = digitalocean(yield* secrets.DIGITALOCEAN_API_TOKEN);
        // For DigitalOcean, capital letters in a name do not matter.
        const idsNow = api.list({ name }).pipe(
          Stream.filter((one) => one.name === name),
          Stream.map((one) => one.id),
          Stream.runCollect,
          // One can be in two pages if the list changes in between.
          Effect.map(Array.dedupe),
        );
        const [found, ...others] = yield* idsNow;
        if (found !== undefined) {
          if (others.length > 0) {
            return yield* conflict(name, [found, ...others]);
          }
          const droplet = yield* api
            .ready(found)
            .pipe(api.inTime(timeoutSeconds));
          return {
            droplet: dropletOf(droplet),
            changed: false,
            sizeMatches: droplet.size_slug === size,
          };
        }
        const made = yield* api.create({
          ...given,
          name,
          size,
          ssh_keys: sshKeys,
          user_data: userData,
        });
        const { id } = made.droplet;
        const { droplet, ids } = yield* Effect.forEach(
          made.links.actions,
          (action) => api.done(id, action.id),
        ).pipe(
          Effect.andThen(Effect.all({ droplet: api.ready(id), ids: idsNow })),
          api.inTime(timeoutSeconds),
          api.after(`Droplet ${String(id)} was created`),
        );
        // Another call can have made one at the same moment.
        const twins = ids.filter((one) => one !== id);
        return twins.length > 0
          ? yield* conflict(name, [id, ...twins])
          : { droplet: dropletOf(droplet), changed: true, sizeMatches: true };
      }),
    ),
  );
