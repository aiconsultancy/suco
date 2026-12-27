import { Schema } from "effect";

/** Nothing has changed. */
export class KubernetesFailed extends Schema.TaggedError<KubernetesFailed>()(
  "KubernetesFailed",
  { reason: Schema.String },
) {}

/** Nobody knows if it happened. Look at the workload before you try again. */
export class KubernetesUncertain extends Schema.TaggedError<KubernetesUncertain>()(
  "KubernetesUncertain",
  { reason: Schema.String },
) {}
