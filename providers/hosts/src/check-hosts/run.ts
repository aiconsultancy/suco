import { Effect, Schema } from "effect";
import { ConfigInvalid, ReplaceFile, ValidateConfig } from "suco/files";
import { PingHost } from "../ping-host/contract.ts";
import { CheckHosts, HostList, HostReport } from "./contract.ts";

/**
 * A ping has 2 seconds, and these include the start of its process. With more pings at once, a slow
 * computer reports hosts that answer as not reachable.
 */
const PING_CONCURRENCY = 16;

const HOST_LIST_JSON_SCHEMA = {
  type: "object",
  properties: { hosts: { type: "array", items: { type: "string" } } },
  required: ["hosts"],
};

const encodeReport = Schema.encodeEffect(
  Schema.fromJsonString(HostReport, { space: 2 }),
);

export const CheckHostsImplementation = CheckHosts.implement(
  Effect.gen(function* () {
    const validateConfig = yield* ValidateConfig;
    const pingHost = yield* PingHost;
    const replaceFile = yield* ReplaceFile;

    return Effect.fn(function* ({ configPath, reportPath }) {
      const { config } = yield* validateConfig({
        path: configPath,
        jsonSchema: HOST_LIST_JSON_SCHEMA,
      }).pipe(Effect.catchTag("UnsupportedJsonSchema", Effect.die));
      const { hosts } = yield* Schema.decodeUnknownEffect(HostList)(
        config,
      ).pipe(
        Effect.mapError((cause) =>
          ConfigInvalid.make({ path: configPath, issue: cause.message }),
        ),
      );

      const pings = yield* Effect.forEach(hosts, (host) => pingHost({ host }), {
        concurrency: PING_CONCURRENCY,
      });
      const hostsWhere = (reachable: boolean) =>
        pings
          .filter((ping) => ping.reachable === reachable)
          .map((ping) => ping.host);
      const report = {
        reachable: hostsWhere(true),
        unreachable: hostsWhere(false),
      };

      const contents = yield* encodeReport(report).pipe(Effect.orDie);
      yield* replaceFile({ path: reportPath, contents });
      return report;
    });
  }),
);
