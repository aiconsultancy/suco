import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer, Schema } from "effect";
import {
  CheckHosts,
  HostReport,
} from "../../src/abilities/check-hosts/contract.ts";
import { CheckHostsLive } from "../../src/abilities/check-hosts/live.ts";
import {
  PingHost,
  PingUnavailable,
} from "../../src/abilities/ping-host/contract.ts";
import { ValidateConfigLive } from "../../src/abilities/validate-config/live.ts";
import { WriteFileLive } from "../../src/abilities/write-file/live.ts";
import { RunLog } from "../../src/runs/index.ts";

/** Replaces one sub-ability: "up" answers, "broken" cannot be pinged. */
const PingHostFake = PingHost.live(
  Effect.succeed(({ host }) =>
    host === "broken"
      ? PingUnavailable.make({ reason: "NotFound" })
      : Effect.succeed({ host, reachable: host === "up" }),
  ),
);

const freshLayer = () =>
  CheckHostsLive.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ValidateConfigLive.layer,
        WriteFileLive.layer,
        PingHostFake.layer,
      ),
    ),
    Layer.provide(RunLog.layerNoop),
    Layer.provideMerge(BunServices.layer),
  );

const check = Effect.fn(function* (config: string) {
  const fs = yield* FileSystem.FileSystem;
  const checkHosts = yield* CheckHosts;
  const dir = yield* fs.makeTempDirectoryScoped();
  yield* fs.writeFileString(`${dir}/hosts.yaml`, config);
  const output = yield* checkHosts({
    configPath: `${dir}/hosts.yaml`,
    reportPath: `${dir}/report.json`,
  });
  return {
    output,
    report: yield* fs
      .readFileString(`${dir}/report.json`)
      .pipe(
        Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(HostReport))),
      ),
  };
});

test("check-hosts reports each host and writes the same report", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { output, report } = yield* check("hosts: [up, down]\n");
      expect(output).toEqual({ reachable: ["up"], unreachable: ["down"] });
      expect(report).toEqual(output);
    }).pipe(Effect.scoped, Effect.provide(freshLayer())),
  ));

test("check-hosts passes on sub-ability failures and refuses unsafe hosts", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const broken = yield* Effect.flip(check("hosts: [broken]\n"));
      expect(broken._tag).toBe("PingUnavailable");
      const option = yield* Effect.flip(check('hosts: ["-f"]\n'));
      expect(option._tag).toBe("ConfigInvalid");
    }).pipe(Effect.scoped, Effect.provide(freshLayer())),
  ));

test("check-hosts fails cleanly if the report has nowhere to go", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const checkHosts = yield* CheckHosts;
      const configPath = `${yield* fs.makeTempDirectoryScoped()}/hosts.yaml`;
      yield* fs.writeFileString(configPath, "hosts: [up]\n");
      const error = yield* Effect.flip(
        checkHosts({ configPath, reportPath: `${configPath}/report.json` }),
      );
      expect(error._tag).toBe("FileNotWritten");
    }).pipe(Effect.scoped, Effect.provide(freshLayer())),
  ));
