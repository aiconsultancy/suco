import { Effect, Schedule } from "effect";
import { makeAskHosts } from "suco/hosts";
import { WaitForHost } from "./contract.ts";

/** Linux has the first, macOS the second. */
const BOOT_ID = `cat /proc/sys/kernel/random/boot_id 2>/dev/null ||
  sysctl -n kern.bootsessionuuid 2>/dev/null || :`;

export const WaitForHostImplementation = WaitForHost.implement(
  Effect.map(makeAskHosts, (ask) =>
    Effect.fn(function* ({ host, since, timeoutSeconds = 120 }) {
      let last: typeof WaitForHost.contract.output.Type = {
        name: host.name,
        ok: false,
        bootId: null,
        problem: "No answer yet",
      };
      const look = ask({
        hosts: [host],
        script: BOOT_ID,
        // A host that goes down can leave a connection open that nobody answers.
        timeoutSeconds: 15,
        read: (stdout) => Effect.succeed({ bootId: stdout.trim() || null }),
      }).pipe(
        Effect.map(({ hosts: [seen], failed: [failure] }) => {
          const bootId = seen?.bootId ?? null;
          const isNew = since === undefined || ![null, since].includes(bootId);
          const problem =
            failure?.reason ?? (isNew ? undefined : "It has not restarted");
          last = {
            name: host.name,
            ok: problem === undefined,
            bootId,
            ...(problem === undefined ? {} : { problem }),
          };
          return last;
        }),
      );
      yield* Effect.repeat(look, {
        until: ({ ok }) => ok,
        schedule: Schedule.spaced("2 seconds"),
      }).pipe(Effect.timeoutOption(`${timeoutSeconds} seconds`));
      return last;
    }),
  ),
);
