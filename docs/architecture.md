# Suco architecture

Follow a host check from the command line to a saved result. On the website,
select a block to see what it does. Each diagram also opens as a full-size SVG.

## Entry points

The CLI, MCP server and [daemon](daemon.md) all run abilities through a
catalogue. Each builds a catalogue for the context in which it runs.

![CLI, MCP and daemon calls use a catalogue to run an ability.](theme/diagrams/overview.svg)

## Inside an ability

When you [write an ability](write.md), put the contract in `contract.ts`
and the handler in `run.ts`. Callers need only the contract.

![A contract and an implementation form a callable ability with typed results and errors.](theme/diagrams/ability.svg)

## Discovery

Suco loads [project abilities](trust.md) from copies that the user trusts.
It checks the files they import too.

![Built-in, installed and trusted project abilities enter the catalogue after dependency resolution.](theme/diagrams/discovery.svg)

## Execution

`ping-host` distinguishes a host that did not answer from a command that
could not run. Only the second case is an error.

![One ping can answer, time out or fail to run.](theme/diagrams/execution.svg)

## Composition

`check-hosts` declares the abilities it calls in `uses`. It can run up
to 16 pings at once. The [run history](history.md) connects the child
calls to the report.

![Validate a host list, ping the hosts, group the results and write a report.](theme/diagrams/composition.svg)

## Safety

The report makes `check-hosts` a `writes` ability. The caller can see
that before it runs any of the steps.

![The most severe safety label applies to the whole call. The agent or daemon applies its policy.](theme/diagrams/safety.svg)

## State across calls

`watch-hosts` compares the latest observations with a saved map. The map
answers “what changed?” while [kept results](state.md#kept-results)
answer “what did the last calls return?”

![Compare current and previous host observations, return changes and keep 20 results.](theme/diagrams/state.svg)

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
can supply the host name, but it cannot choose which ability runs.

![Cron and installed services emit events. Triggers match them and map input for a cancellable run.](theme/diagrams/events.svg)

## Providers

A provider groups related abilities. For example, the hosts provider
includes `ping-host`, `check-hosts` and `watch-hosts`.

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
