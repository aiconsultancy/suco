import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer, Ref, Schema } from "effect";
import {
  ReplaceFileImplementation,
  ValidateConfigImplementation,
} from "suco/files";
import { RunLog } from "suco/runs";
import { memoryStatesLayer } from "suco/state";
import { CheckHosts, HostReport } from "../src/check-hosts/contract.ts";
import { CheckHostsImplementation } from "../src/check-hosts/run.ts";
import { PingHost, PingUnavailable } from "../src/ping-host/contract.ts";
import { WatchHosts } from "../src/watch-hosts/contract.ts";
import { WatchHostsImplementation } from "../src/watch-hosts/run.ts";

test("check-hosts writes report / propagates errors and watch-hosts reports only changes", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const down = yield* Ref.make("down");
      const ping = PingHost.implement(
        Effect.succeed(({ host }) =>
          host === "broken"
            ? PingUnavailable.make({ reason: "NotFound" })
            : Ref.get(down).pipe(
                Effect.map((bad) => ({ host, reachable: host !== bad })),
              ),
        ),
      );
      const layer = Layer.mergeAll(
        CheckHostsImplementation.layer,
        WatchHostsImplementation.layer,
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            ValidateConfigImplementation.layer,
            ReplaceFileImplementation.layer,
            ping.layer,
          ),
        ),
        Layer.provide([memoryStatesLayer, RunLog.layerNoop]),
        Layer.provideMerge(BunServices.layer),
      );

      yield* Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped();
        const checkHosts = yield* CheckHosts;
        const runCheck = (config: string, badReport = false) =>
          Effect.gen(function* () {
            const configPath = `${dir}/hosts.yaml`;
            const reportPath = badReport
              ? `${configPath}/r.json`
              : `${dir}/r.json`;
            yield* fs.writeFileString(configPath, config);
            const output = yield* checkHosts({ configPath, reportPath });
            const report = yield* fs
              .readFileString(reportPath)
              .pipe(
                Effect.flatMap(
                  Schema.decodeEffect(Schema.fromJsonString(HostReport)),
                ),
              );
            return { output, report };
          });

        const { output, report } = yield* runCheck("hosts: [up, down]\n");
        expect(output).toEqual({ reachable: ["up"], unreachable: ["down"] });
        expect(report).toEqual(output);
        expect((yield* Effect.flip(runCheck("hosts: [broken]\n")))._tag).toBe(
          "PingUnavailable",
        );
        expect((yield* Effect.flip(runCheck('hosts: ["-f"]\n')))._tag).toBe(
          "ConfigInvalid",
        );
        expect((yield* Effect.flip(runCheck("hosts: [up]\n", true)))._tag).toBe(
          "FileNotWritten",
        );

        const watch = yield* WatchHosts;
        const seen = (...hosts: ReadonlyArray<string>) =>
          watch({ hosts }).pipe(Effect.map(({ changes }) => changes));
        yield* Ref.set(down, "db");
        expect(yield* seen("web", "db", "web")).toEqual([
          { host: "web", reachable: true, before: null },
          { host: "db", reachable: false, before: null },
        ]);
        expect(yield* seen("web", "db")).toEqual([]);
        yield* Ref.set(down, "web");
        expect(yield* seen("db")).toEqual([
          { host: "db", reachable: true, before: false },
        ]);
        expect(yield* seen("web", "db")).toEqual([
          { host: "web", reachable: false, before: true },
        ]);
      }).pipe(Effect.scoped, Effect.provide(layer));
    }),
  ));
