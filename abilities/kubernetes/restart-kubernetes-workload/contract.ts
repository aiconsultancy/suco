import { Schema } from "effect";
import { Ability } from "suco";
import {
  KubernetesFailed,
  KubernetesUncertain,
} from "../_kubernetes/errors.ts";
import { targetOf } from "../_kubernetes/schemas.ts";

export class RestartKubernetesWorkload extends Ability(
  "restart-kubernetes-workload",
  {
    description:
      "Restart one Kubernetes Deployment, StatefulSet or DaemonSet and wait for its rollout. Each call starts a new rollout and can interrupt service.",
    effect: "destroys",
    input: {
      ...targetOf("deployment", "statefulset", "daemonset"),
      waitSeconds: Schema.optionalKey(
        Schema.Int.check(
          Schema.isBetween({ minimum: 1, maximum: 300 }),
        ).annotate({ description: "Default: 60" }),
      ),
    },
    output: {
      ready: Schema.Boolean,
      reason: Schema.optionalKey(
        Schema.String.annotate({
          description: "Why it is not ready. The restart itself was made",
        }),
      ),
    },
    errors: [KubernetesFailed, KubernetesUncertain],
  },
) {}
