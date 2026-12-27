import { Buffer } from "node:buffer";
import { Effect } from "effect";
import { makeRead, resource } from "../_kubernetes/service.ts";
import { LONGEST, ReadKubernetesLogs } from "./contract.ts";

export const ReadKubernetesLogsImplementation = ReadKubernetesLogs.implement(
  Effect.map(makeRead, (read) =>
    Effect.fn(function* ({
      kind,
      name,
      container,
      previous,
      lines = 50,
      ...scope
    }) {
      const all = yield* read(scope)([
        "logs",
        resource(kind, name),
        "--prefix",
        // Without it, a workload without a Pod takes a long time.
        "--pod-running-timeout=1s",
        `--tail=${String(lines)}`,
        `--previous=${String(previous === true)}`,
        ...(container === undefined ? [] : [`--container=${container}`]),
      ]);
      const bytes = Buffer.from(all);
      const cut = bytes.length - LONGEST;
      if (cut <= 0) {
        return { logs: all, truncated: false };
      }
      const newline = bytes.indexOf("\n", cut - 1);
      return {
        logs: newline < 0 ? "" : bytes.toString("utf8", newline + 1),
        truncated: true,
      };
    }),
  ),
);
