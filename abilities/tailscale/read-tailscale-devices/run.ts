import { DateTime, Effect, Predicate } from "effect";
import { makeReadStatus, nameOf } from "../_tailscale/index.ts";
import { ReadTailscaleDevices } from "./contract.ts";

/** Go gives the year 1 if it has no time. */
const given = (time: DateTime.Utc | undefined) =>
  time === undefined || DateTime.toEpochMillis(time) < 0 ? null : time;

export const ReadTailscaleDevicesImplementation =
  ReadTailscaleDevices.implement(
    Effect.map(makeReadStatus, (readStatus) =>
      Effect.fn(function* ({ expiringWithinDays = 14, limit = 100 }) {
        const { Self, Peer } = yield* readStatus;
        const now = yield* DateTime.now;
        const soon = DateTime.add(now, { days: expiringWithinDays });
        const devices = [Self, ...Object.values(Peer ?? {})]
          .filter(Predicate.isNotNull)
          .map((peer) => {
            const keyExpiresAt = given(peer.KeyExpiry);
            const endsBefore = (time: DateTime.Utc) =>
              keyExpiresAt !== null &&
              DateTime.isLessThanOrEqualTo(keyExpiresAt, time);
            return {
              name: nameOf(peer),
              dnsName: peer.DNSName.replace(/\.$/u, ""),
              addresses: peer.TailscaleIPs ?? [],
              system: peer.OS,
              online: peer.Online,
              lastSeen: given(peer.LastSeen),
              keyExpiresAt,
              keyExpired: peer.Expired === true || endsBefore(now),
              keyExpiringSoon: peer.Expired === true || endsBefore(soon),
              thisComputer: peer === Self,
            };
          })
          .toSorted((a, b) => a.name.localeCompare(b.name));
        return {
          devices: devices.slice(0, limit),
          found: devices.length,
          more: devices.length > limit,
        };
      }),
    ),
  );
