import { Effect, Stream } from "effect";
import { makeHetzner, serverOf } from "../_hetzner/index.ts";
import { MOST, ReadHetznerServers } from "./contract.ts";

export const ReadHetznerServersImplementation = ReadHetznerServers.implement(
  Effect.map(makeHetzner, (hetzner) =>
    Effect.fn(function* (_, { secrets }) {
      const servers = yield* hetzner(yield* secrets.HETZNER_API_TOKEN)
        .list()
        .pipe(Stream.take(MOST + 1), Stream.runCollect);
      return {
        servers: servers.slice(0, MOST).map(serverOf),
        more: servers.length > MOST,
      };
    }),
  ),
);
