import { Effect } from "effect";
import { makeExecute } from "suco/commands";
import { TailscaleDeviceNotFound, unavailable } from "../_tailscale/index.ts";
import { CheckTailscaleConnection } from "./contract.ts";

/** Tailscale rounds the time to milliseconds. */
const PONG =
  /^pong from .+ via (?<via>.+) in (?<time>[\d.]+)(?<unit>m?s)\s*$/gmu;
const UNREACHABLE =
  /no reply|timed out|direct connection not established|node key has expired/iu;
const NOT_FOUND =
  /error looking up IP|no IPs found|node found but lacks an IP|no such host|no matching peer/iu;
const LOCAL = /is local Tailscale IP/u;

const NOTHING = {
  reachable: false,
  direct: false,
  relay: null,
  latencyMs: null,
  replies: 0,
  reason: null,
};

export const CheckTailscaleConnectionImplementation =
  CheckTailscaleConnection.implement(
    Effect.map(makeExecute, (execute) =>
      Effect.fn(function* ({ host, pings = 3, timeoutSeconds = 5 }) {
        const { exitCode, stdout, stderr } = yield* execute("tailscale", [
          "ping",
          `-c=${pings}`,
          `-timeout=${timeoutSeconds}s`,
          "-until-direct=false",
          host,
        ]).pipe(
          Effect.timeout(`${pings * (timeoutSeconds + 1) + 5} seconds`),
          Effect.mapError(({ message }) => unavailable(message)),
        );
        const replies = [...stdout.matchAll(PONG)];
        const last = replies.at(-1)?.groups;
        if (last !== undefined) {
          const { via = "", time, unit } = last;
          const direct = !/^(?:DERP|peer-relay)\(/u.test(via);
          return {
            reachable: true,
            direct,
            relay: direct ? null : via,
            latencyMs: Number(time) * (unit === "s" ? 1000 : 1),
            replies: replies.length,
            reason: null,
          };
        }
        const reason = `${stderr}\n${stdout}`.trim();
        if (LOCAL.test(reason)) {
          return { ...NOTHING, reachable: true, direct: true, latencyMs: 0 };
        }
        if (NOT_FOUND.test(reason)) {
          return yield* TailscaleDeviceNotFound.make({ host, reason });
        }
        return UNREACHABLE.test(reason)
          ? { ...NOTHING, reason }
          : yield* unavailable(reason || `Exit code ${String(exitCode)}`);
      }),
    ),
  );
