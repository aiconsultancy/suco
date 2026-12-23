import { expect, test } from "bun:test";
import { Effect, Layer, Ref } from "effect";
import { PingHost } from "../../src/abilities/ping-host/contract.ts";
import { WatchHosts } from "../../src/abilities/watch-hosts/contract.ts";
import { WatchHostsLive } from "../../src/abilities/watch-hosts/live.ts";
import { RunLog } from "../../src/runs/index.ts";
import { memoryStatesLayer } from "../../src/state/index.ts";

test("watch-hosts reports only what changed since the last check", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const down = yield* Ref.make("db");
      const ping = PingHost.live(
        Effect.succeed(({ host }) =>
          Ref.get(down).pipe(
            Effect.map((name) => ({ host, reachable: host !== name })),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const watchHosts = yield* WatchHosts;
        const check = (...hosts: ReadonlyArray<string>) =>
          watchHosts({ hosts }).pipe(Effect.map(({ changes }) => changes));

        expect(yield* check("web", "db", "web")).toEqual([
          { host: "web", reachable: true, before: null },
          { host: "db", reachable: false, before: null },
        ]);
        expect(yield* check("web", "db")).toEqual([]);

        yield* Ref.set(down, "web");
        // A host that is not in this check keeps its last result.
        expect(yield* check("db")).toEqual([
          { host: "db", reachable: true, before: false },
        ]);
        expect(yield* check("web", "db")).toEqual([
          { host: "web", reachable: false, before: true },
        ]);
      }).pipe(
        Effect.provide(
          WatchHostsLive.layer.pipe(
            Layer.provide(ping.layer),
            Layer.provide([memoryStatesLayer, RunLog.layerNoop]),
          ),
        ),
      );
    }),
  ));
