import { Schema } from "effect";
import { Ability } from "suco";
import {
  KubernetesFailed,
  KubernetesUncertain,
} from "../_kubernetes/errors.ts";
import { targetOf } from "../_kubernetes/schemas.ts";

export class ScaleKubernetesWorkload extends Ability(
  "scale-kubernetes-workload",
  {
    description:
      "Set the replica count of one Kubernetes Deployment or StatefulSet and read it back. Scaling can interrupt service or raise costs.",
    effect: "destroys",
    input: {
      ...targetOf("deployment", "statefulset"),
      replicas: Schema.Int.check(
        Schema.isBetween({ minimum: 0, maximum: 2_147_483_647 }),
      ),
    },
    output: {
      replicas: Schema.Int.annotate({
        description:
          "What it has now. Another number means that an autoscaler or a person changed it again",
      }),
      changed: Schema.Boolean,
    },
    errors: [KubernetesFailed, KubernetesUncertain],
  },
) {}
