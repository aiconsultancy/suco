# Suco architecture

**The shop API keeps restarting. What should the on-call team see?**

Prometheus knows which alert fired. Kubernetes knows which Pod is failing.
The team wants one message with both facts, even if you check every minute.

The [send-new-alerts workflow](../examples/.agents/abilities/send-new-alerts/workflow.yaml)
takes two inputs. The agent chooses a cluster and a notification topic:

```json
{ "context": "prod", "topic": "shop-alerts-x7Kq" }
```

Here is the message for a single new alert:

```text
KubePodCrashLooping: API keeps restarting
Pod api-7d9f: CrashLoopBackOff
Deployment api: MinimumReplicasUnavailable
```

On the next check, the Pod is still failing. The workflow returns
`new: []` and sends nothing. If the alert clears and later fires again,
the team gets a new message.

## What passes between steps

In Bash you could pipe `curl` through `jq` to select firing alerts,
then parse `kubectl` output for each affected namespace. You would
also need to save the previous label sets and handle failed queries.
With Suco, you define those rules once. The agent calls `send-new-alerts`
by name on each run.

Suco follows the Unix idea of composing small tools. The connection between
two abilities is a checked field. For example, this is how the workflow
passes an alert to a second workflow:

```yaml
id: cluster
run: check-namespace
with:
  context: { $from: input.context }
  namespace: { $from: alert.labels.namespace }
```

| Step                     | Takes                             | Gives the next step                          |
| ------------------------ | --------------------------------- | -------------------------------------------- |
| `read-prometheus-status` | Configured Prometheus server      | Alert state, labels and summary              |
| `check-namespace`        | Cluster context and namespace     | `problems`, a summary of unhealthy workloads |
| `send-ntfy-message`      | Topic, title and combined message | `messageId`                                  |

The agent supplies `context` and `topic`. Suco processes intermediate
responses locally. The agent gets the workflow result, including new
messages and the labels still firing. It can inspect individual calls
in the [run history](history.md) or export [OpenTelemetry traces](traces.md).

**Sending a notification cannot be undone.** Follow the
[setup and read-only preview](../examples/README.md#prometheus-alerts-with-kubernetes-details)
before you send anything. On the website, select a block for details.

## Entry points

The CLI, MCP server and [daemon](daemon.md) all run abilities through a
catalogue. Each builds a catalogue for the context in which it runs.

![CLI, MCP and daemon calls use a catalogue to run an ability.](theme/diagrams/overview.svg)

## Inside an ability

When you [write an ability](write.md) in TypeScript, put the contract in
`contract.ts` and the handler in `run.ts`. A workflow can call it by
name without knowing how it talks to the service.

![A contract and an implementation form a callable ability with typed results and errors.](theme/diagrams/ability.svg)

## Discovery

Suco loads [project abilities](trust.md) from copies that the user trusts.
It checks the files they import too.

![Built-in, installed and trusted project abilities enter the catalogue after dependency resolution.](theme/diagrams/discovery.svg)

## Execution

`check-namespace` can return an empty `problems` string. That means it
found no problems in the workloads it inspected. If the Kubernetes call
fails with `KubernetesFailed`, the parent workflow adds `Cluster unavailable`
to the alert instead.

![A namespace check can report a problem, find none or fail to reach the cluster.](theme/diagrams/execution.svg)

## Composition

The workflow processes up to four alerts at once. It skips alerts that
are pending or already known. An alert without a namespace goes straight
into the message with its summary.

![Select new firing alerts, add Kubernetes details where available and send one message.](theme/diagrams/composition.svg)

## Safety

`check-namespace` only reads. `send-new-alerts` inherits `destroys`
from the notification step. You can run the same namespace check
independently to investigate a problem without notifying anyone.

![The most severe safety label applies to the whole call. The agent or daemon applies its policy.](theme/diagrams/safety.svg)

## State across calls

The workflow keeps 20 [results](state.md#kept-results). It compares
each firing alert’s full label set with `last.output.firing` from the
previous successful call. If Prometheus returns an incomplete alert or
rule list, the workflow stops before it can mistake missing data for a recovery.

![A new alert sends a message. A repeat stays quiet. A recurrence after recovery sends again.](theme/diagrams/state.svg)

## Storage

`AbilityStates` stores values that abilities use. `RunLog` records what
ran. Sharing state does not move run history to a remote database.

![Ability state can use local or remote storage. Run history uses SQLite or memory.](theme/diagrams/storage.svg)

## Remote state

The CLI can [share state](state.md#choose-remote-storage-for-a-project)
between computers. The daemon currently uses local storage or memory.

![Choose PostgreSQL, Cloudflare D1, S3 or Azure Blob for shared state.](theme/diagrams/remote.svg)

## Workflows

A [workflow](workflows.md) names the result of each step so later steps
can use it. A `fail` step stops the workflow with an error.

![A workflow calls abilities, processes lists or selects a case before returning an output.](theme/diagrams/workflows.svg)

## Event services

A [trigger](daemon.md#connect-a-service) chooses a fixed target. The event
can supply a schedule tick, but it cannot choose which ability runs.
To schedule this workflow, the trigger must set `allowDestroys: true`.

![Cron and installed services emit events. Triggers match them and map input for a cancellable run.](theme/diagrams/events.svg)

## Providers

A provider groups built-in abilities. The alert workflow uses
[first-party abilities](add.md) that you install separately. Both kinds
expose the same contract to the caller.

![Providers register handlers and can supply a shared client for their own abilities.](theme/diagrams/provider.svg)

## Package dependencies

The arrows here show which packages use others. Core defines the interfaces.
The CLI connects them to implementations for the host.

![The CLI connects the library, daemon and local storage to portable core interfaces.](theme/diagrams/boundaries.svg)

## Regenerate the diagrams

Edit the [diagram definitions](../.agents/abilities/draw-architecture/diagrams.ts)
or the [shared drawing code](../.agents/abilities/draw-architecture/draw.ts).
Review and [trust](trust.md) `draw-architecture` after each change.
From the repository root, run `suco run draw-architecture`.
