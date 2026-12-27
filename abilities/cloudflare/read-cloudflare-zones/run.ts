import { Effect, Stream } from "effect";
import { makeCloudflare } from "../_cloudflare/index.ts";
import { MOST, ReadCloudflareZones } from "./contract.ts";

export const ReadCloudflareZonesImplementation = ReadCloudflareZones.implement(
  Effect.map(makeCloudflare, (cloudflare) =>
    Effect.fn(function* (_, { secrets }) {
      const { zones } = cloudflare(yield* secrets.CLOUDFLARE_API_TOKEN);
      const all = yield* zones.pipe(Stream.take(MOST + 1), Stream.runCollect);
      return {
        zones: all
          .slice(0, MOST)
          .map(({ id: _id, name_servers: nameServers, ...zone }) => ({
            ...zone,
            nameServers,
          })),
        more: all.length > MOST,
      };
    }),
  ),
);
