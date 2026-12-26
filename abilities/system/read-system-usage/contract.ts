import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { HostsFailed, SshHosts } from "suco/hosts";

const Bytes = Schema.Int;

export const Memory = Schema.Struct({
  totalBytes: Bytes,
  availableBytes: Bytes.annotate({
    description: "What programs can still get, without swap",
  }),
});
export const Swap = Schema.Struct({ totalBytes: Bytes, usedBytes: Bytes });
export const Disk = Schema.Struct({
  mount: Schema.String.annotate({ description: "Where it is, such as /" }),
  source: Schema.String,
  kind: Schema.optionalKey(Schema.String),
  totalBytes: Bytes,
  usedBytes: Bytes,
  availableBytes: Bytes,
  usedPercent: Schema.Int,
});

export const Usage = Schema.Struct({
  hostname: Schema.String,
  os: Schema.String.annotate({ description: "Such as Ubuntu 24.04.3 LTS" }),
  kernel: Schema.String,
  machine: Schema.String.annotate({ description: "Such as x86_64" }),
  uptimeSeconds: Schema.Int,
  cpus: Schema.Int,
  load: Schema.Array(Schema.Finite).annotate({
    description:
      "How many programs used or wanted a CPU, on average in the last 1, 5 and 15 minutes. More than `cpus` is too much",
  }),
  memory: Memory,
  swap: Swap,
  disks: Schema.Array(Disk).annotate({
    description:
      "Each real disk or share one time, without those that are only in memory",
  }),
  sharesMissing: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "True if a network share did not answer, so `disks` has only what is in the computer",
    }),
  ),
});

export class ReadSystemUsage extends Ability("read-system-usage", {
  description:
    "How full are the disks and the memory of a computer, how busy are its CPUs, what system does it have, and when did it start? Of this computer, or of several over SSH at the same time.",
  effect: "reads",
  input: { hosts: SshHosts },
  output: {
    systems: Schema.Array(
      Schema.Struct({ name: Schema.String, ...Usage.fields }),
    ),
    failed: HostsFailed,
  },
  errors: [CommandFailed],
}) {}
