import { Effect, Record, Schema } from "effect";
import {
  makeAskTailscale,
  makeReadStatus,
  nameOf,
} from "../_tailscale/index.ts";
import { Strings } from "../_tailscale/schemas.ts";
import { ReadTailscaleSettings } from "./contract.ts";

const Dns = Schema.Struct({
  TailscaleDNS: Schema.Boolean,
  SearchDomains: Strings,
  SplitDNSRoutes: Schema.Record(
    Schema.String,
    Schema.Array(Schema.Struct({ Addr: Schema.String })),
  ).pipe(Schema.NullOr, Schema.optionalKey),
  SystemDNSError: Schema.optionalKey(Schema.String),
}).pipe(Schema.fromJsonString);

export const ReadTailscaleSettingsImplementation =
  ReadTailscaleSettings.implement(
    Effect.gen(function* () {
      const ask = yield* makeAskTailscale;
      const readStatus = yield* makeReadStatus;

      return Effect.fn(function* () {
        const status = yield* readStatus;
        const dns = yield* ask(["dns", "status", "--json"], Dns);
        const exit = status.ExitNodeStatus ?? null;
        const peer = Object.values(status.Peer ?? {}).find(
          ({ ID }) => ID === exit?.ID,
        );
        return {
          exitNode: exit && {
            name: peer === undefined ? exit.ID : nameOf(peer),
            online: exit.Online,
          },
          routes: status.Self?.PrimaryRoutes ?? [],
          dns: {
            magicDnsEnabled: status.CurrentTailnet?.MagicDNSEnabled ?? false,
            magicDnsSuffix: status.CurrentTailnet?.MagicDNSSuffix ?? null,
            tailscaleDns: dns.TailscaleDNS,
            searchDomains: dns.SearchDomains ?? [],
            splitDns: Record.map(dns.SplitDNSRoutes ?? {}, (resolvers) =>
              resolvers.map(({ Addr }) => Addr),
            ),
            systemError: dns.SystemDNSError || null,
          },
          warnings: status.Health ?? [],
        };
      });
    }),
  );
