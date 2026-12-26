import { Effect } from "effect";
import { PingHost } from "../ping-host/contract.ts";
import { WatchHosts } from "./contract.ts";

/**
 * A ping has 2 seconds, and these include the start of its process. With more pings at once, a slow
 * computer reports hosts that answer as not reachable.
 */
const PING_CONCURRENCY = 16;

export const WatchHostsImplementation = WatchHosts.implement(
  Effect.gen(function* () {
    const pingHost = yield* PingHost;

    return Effect.fn(function* ({ hosts }, state) {
      const pings = yield* Effect.forEach(
        new Set(hosts),
        (host) => pingHost({ host }),
        { concurrency: PING_CONCURRENCY },
      );
      return yield* state.modify(({ reachable }) => {
        const before = new Map(Object.entries(reachable));
        const changes = pings
          .filter((ping) => before.get(ping.host) !== ping.reachable)
          .map((ping) => ({ ...ping, before: before.get(ping.host) ?? null }));
        const now = pings.map((ping) => [ping.host, ping.reachable] as const);
        return [
          { changes },
          { reachable: Object.fromEntries([...before, ...now]) },
        ];
      });
    });
  }),
);
