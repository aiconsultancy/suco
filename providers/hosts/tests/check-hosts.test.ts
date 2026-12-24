import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer, Ref, Schema } from "effect";
import { ValidateConfigLive, WriteFileLive } from "suco/files";
import { RunLog } from "suco/runs";
import { memoryStatesLayer } from "suco/state";
import { CheckHosts, HostReport } from "../src/check-hosts/contract.ts";
import { CheckHostsLive } from "../src/check-hosts/live.ts";
import { PingHost, PingUnavailable } from "../src/ping-host/contract.ts";
import { WatchHosts } from "../src/watch-hosts/contract.ts";
import { WatchHostsLive } from "../src/watch-hosts/live.ts";

const makeLayer = (down: Ref.Ref<string>) => {
  const ping = PingHost.live(
    Effect.succeed(({ host }) =>
      host === "broken"
        ? PingUnavailable.make({ reason: "NotFound" })
        : Ref.get(down).pipe(
            Effect.map((bad) => ({ host, reachable: host !== bad })),
          ),
    ),
  );
  return Layer.mergeAll(CheckHostsLive.layer, WatchHostsLive.layer).pipe(
    Layer.provide(
      Layer.mergeAll(ValidateConfigLive.layer, WriteFileLive.layer, ping.layer),
    ),
    Layer.provide([memoryStatesLayer, RunLog.layerNoop]),
    Layer.provideMerge(BunServices.layer),
  );
};

test("check-hosts writes the report and propagates sub-ability failures", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const down = yield* Ref.make("down");
      const check = (config: string, badReport = false) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const dir = yield* fs.makeTempDirectoryScoped();
          const configPath = `${dir}/hosts.yaml`;
          const reportPath = badReport
            ? `${configPath}/report.json`
            : `${dir}/report.json`;
          yield* fs.writeFileString(configPath, config);
          const output = yield* (yield* CheckHosts)({
            configPath,
            reportPath,
          });
          const report = yield* fs
            .readFileString(reportPath)
            .pipe(
              Effect.flatMap(
                Schema.decodeEffect(Schema.fromJsonString(HostReport)),
              ),
            );
          return { output, report };
        }).pipe(Effect.scoped);

      yield* Effect.gen(function* () {
        const { output, report } = yield* check("hosts: [up, down]\n");
        expect(output).toEqual({ reachable: ["up"], unreachable: ["down"] });
        expect(report).toEqual(output);
        expect((yield* Effect.flip(check("hosts: [broken]\n")))._tag).toBe(
          "PingUnavailable",
        );
        expect((yield* Effect.flip(check('hosts: ["-f"]\n')))._tag).toBe(
          "ConfigInvalid",
        );
        expect((yield* Effect.flip(check("hosts: [up]\n", true)))._tag).toBe(
          "FileNotWritten",
        );
      }).pipe(Effect.provide(makeLayer(down)));
    }),
  ));

test("watch-hosts reports only what changed since the last check", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const down = yield* Ref.make("db");
      yield* Effect.gen(function* () {
        const watch = yield* WatchHosts;
        const check = (...hosts: ReadonlyArray<string>) =>
          watch({ hosts }).pipe(Effect.map(({ changes }) => changes));
        expect(yield* check("web", "db", "web")).toEqual([
          { host: "web", reachable: true, before: null },
          { host: "db", reachable: false, before: null },
        ]);
        expect(yield* check("web", "db")).toEqual([]);
        yield* Ref.set(down, "web");
        expect(yield* check("db")).toEqual([
          { host: "db", reachable: true, before: false },
        ]);
        expect(yield* check("web", "db")).toEqual([
          { host: "web", reachable: false, before: true },
        ]);
      }).pipe(Effect.provide(makeLayer(down)));
    }),
  ));
