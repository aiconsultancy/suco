# Use abilities in Alchemy

[Alchemy](https://alchemy.run) runs programs in the cloud: agents, schedules, webhooks and durable
workflows. `@aiconsultancy/suco/alchemy` makes an ability a part of such a program, with the same contract.

## Install

`@aiconsultancy/suco/alchemy` needs `@alchemy.run/ai`, which Suco does not install for you:

```sh
bun add @aiconsultancy/suco @alchemy.run/ai@2.0.0-beta.88
```

Suco is TypeScript that is not compiled. So your `tsconfig.json` must have `allowImportingTsExtensions`.

An ability that starts programs, such as `ping-host`, cannot run in a Cloudflare Worker.

## Give an ability to an agent

`asTool` makes an ability a tool that an Alchemy process can mention:

```ts
import { asTool } from "@aiconsultancy/suco/alchemy";
import { PingHost } from "@aiconsultancy/suco/hosts";
import * as AI from "@alchemy.run/ai";

export class Watcher extends (AI.Process<Watcher>()("Watcher", {
  description: "Say which hosts do not answer.",
})`Check each host with ${asTool(PingHost)}.`) {}
```

## Make a call a durable step

`runStep` makes a call one step of a durable workflow. If the program stops, the workflow goes on later, and
does not run a step again that has ended:

```ts
Effect.fnUntraced(function* ({ host }) {
  const before = yield* runStep("ping before", PingHost, { host });
  yield* DurableDeferred.await(Approved);
  const after = yield* runStep("ping after", PingHost, { host });
  return [before.reachable, after.reachable];
});
```

- **Give each step of a workflow its own name.** A second step with the same name gets the result of the first.
- **A step that is cut off runs again from its start.** Be careful with an ability that writes or destroys, and
  with a composite, because all its abilities run again.
- **Do not return a secret.** Suco replaces a declared secret with `<redacted>`, which can break the rule of a
  field, such as a pattern. A step accepts that. A tool call crashes, after the ability did its work.

In a schedule or a webhook, call an ability as in any other code: `yield* PingHost` gives a function.

## Provide the abilities

The program must provide the `layer` of each ability, and what that layer needs:

- `InspectRunsLive.layer` and the other abilities are in the areas of Suco, such as
  `@aiconsultancy/suco/history`.
- `Linear.layer`, from `@aiconsultancy/suco/linear`, is for the abilities of Linear.
- `sqlHistory` keeps the run history, and `sqlState` keeps the state, in the SQL database of your program.

In a Cloudflare Worker, that database is D1:

```ts
import { sqlHistory, sqlState } from "@aiconsultancy/suco/alchemy";
import * as SQL from "@alchemy.run/cloudflare/D1/SQL";

const d1 = yield * Cloudflare.D1.QueryDatabase(Database);
const abilities = Layer.mergeAll(
  CountVisitsLive.layer,
  InspectRunsLive.layer,
).pipe(
  Layer.provide([sqlHistory({ keepFor: "7 days" }), sqlState]),
  Layer.provide(SQL.D1Layer(d1)),
);
```

`sqlHistory` and `sqlState` work with each `SqlClient` of Effect for SQLite. They make the tables `suco_runs`,
`suco_callers` and `suco_state` the first time that you use them.

### The history

- It keeps the runs of 30 days, unless you set `keepFor`. It removes older runs while a program uses it, so a run
  can stay for up to an hour longer, or until the next use.
- An ability waits until its run is recorded, because a Worker cannot work after its answer. If that fails, the
  ability still works, and there is a warning in the log.
- `withoutHistory` keeps no history.

### The state

- All programs that use the same database share the state, also in different stages. So give each stage its own
  database.
- Two calls at the same time do not lose a change, but `modify` can run its function again. So do nothing else in
  that function.
- Without `sqlState`, an ability that has state fails with `StateUnavailable`.
