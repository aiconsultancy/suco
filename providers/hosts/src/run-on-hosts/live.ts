import { Effect } from "effect";
import { makeRunOnHost } from "../../client/index.ts";
import { RunOnHosts } from "./contract.ts";

const AT_ONCE = 8;

export const RunOnHostsLive = RunOnHosts.live(
  Effect.gen(function* () {
    const runOnHost = yield* makeRunOnHost;

    return Effect.fn(function* ({ hosts, atOnce = AT_ONCE, ...options }) {
      const results = yield* Effect.forEach(
        hosts,
        (host) => runOnHost(host, options),
        { concurrency: atOnce },
      );
      const failed = results.filter(({ ok }) => !ok).map(({ name }) => name);
      return { results, failed };
    });
  }),
);
