import { Effect, Schema } from "effect";

/** Go gives null for an empty list, and can leave one out. */
export const Strings = Schema.String.pipe(
  Schema.Array,
  Schema.NullOr,
  Schema.withDecodingDefaultKey(Effect.succeed(null)),
);

/** Only what the abilities read: https://github.com/tailscale/tailscale/blob/main/ipn/ipnstate/ipnstate.go. */
const Peer = Schema.Struct({
  ID: Schema.String,
  HostName: Schema.String,
  DNSName: Schema.String,
  OS: Schema.String,
  TailscaleIPs: Strings,
  Online: Schema.Boolean,
  LastSeen: Schema.DateTimeUtcFromString,
  Expired: Schema.optionalKey(Schema.Boolean),
  KeyExpiry: Schema.optionalKey(Schema.DateTimeUtcFromString),
  PrimaryRoutes: Strings,
});

export const Status = Schema.Struct({
  BackendState: Schema.String,
  Health: Strings,
  Self: Schema.NullOr(Peer),
  Peer: Schema.NullOr(Schema.Record(Schema.String, Peer)),
  ExitNodeStatus: Schema.Struct({
    ID: Schema.String,
    Online: Schema.Boolean,
  }).pipe(Schema.NullOr, Schema.optionalKey),
  CurrentTailnet: Schema.NullOr(
    Schema.Struct({
      MagicDNSEnabled: Schema.Boolean,
      MagicDNSSuffix: Schema.String,
    }),
  ),
}).pipe(Schema.fromJsonString);

export const nameOf = ({ HostName, DNSName, ID }: typeof Peer.Type) =>
  HostName || DNSName.split(".")[0] || ID;
