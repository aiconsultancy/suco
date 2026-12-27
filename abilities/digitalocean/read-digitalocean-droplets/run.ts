import { Effect, Stream } from "effect";
import { makeDigitalOcean, dropletOf } from "../_digitalocean/index.ts";
import { MOST, ReadDigitalOceanDroplets } from "./contract.ts";

export const ReadDigitalOceanDropletsImplementation =
  ReadDigitalOceanDroplets.implement(
    Effect.map(makeDigitalOcean, (digitalocean) =>
      Effect.fn(function* (_, { secrets }) {
        const droplets = yield* digitalocean(
          yield* secrets.DIGITALOCEAN_API_TOKEN,
        )
          .list()
          .pipe(Stream.take(MOST + 1), Stream.runCollect);
        return {
          droplets: droplets.slice(0, MOST).map(dropletOf),
          more: droplets.length > MOST,
        };
      }),
    ),
  );
