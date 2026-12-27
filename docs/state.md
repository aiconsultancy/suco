# State and kept results

An ability can remember something between calls in two ways:

- **State** is what the ability itself needs the next time, such as the last answer of each host.
- **Kept results** are what the ability returned, for a later session or another ability.

## See and clear the state

`watch-hosts` remembers the last answer of each host, so it returns only what changed:

```sh
suco run watch-hosts --input '{"hosts":["127.0.0.1"]}'
suco state watch-hosts           # show what it remembers here
suco state watch-hosts --clear   # forget it
```

Each project has its own state. A project is a Git repository with all its worktrees, or a folder that is
not in a repository. If you move a project, its abilities start without state.

An ability can also share its state between all your projects. `suco show` and `suco state` then have
`"scope": "user"`.

## Give your ability a state

The contract says what the ability remembers. The handler gets the state as its second argument:

```ts
import { Effect, Schema } from "effect";
import { Ability, StateUnavailable } from "suco";

export class CountCalls extends Ability("count-calls", {
  description: "How often was this called?",
  effect: "reads",
  input: {},
  output: { calls: Schema.Int },
  errors: [StateUnavailable],
  // With `scope: "user"`, all your projects share it.
  state: { fields: { calls: Schema.Int }, initial: { calls: 0 } },
}) {}

export const CountCallsImplementation = CountCalls.implement(
  Effect.succeed((_, state) =>
    // It returns the output, and then the new state. `state.get` only reads.
    state.modify(({ calls }) => [{ calls: calls + 1 }, { calls: calls + 1 }]),
  ),
);
```

**`state.modify` can run your function again, so do nothing else in it.** Nothing locks the state while an ability works. If
another call changes it in the meantime, Suco calls your function again with the new state. Only this function runs again, not
the ability. Do the slow work first, and call `modify` last.

Make the new state from the one that your function gets, and not from an earlier `state.get`. Only then no change of another
call is lost.

If Suco cannot read or write the state, or if others change it 100 times in between, the ability fails with
`StateUnavailable`.

State is plain text in the file `state.sqlite`, in the folder that
[`SUCO_DATA`](history.md#where-suco-keeps-the-history) sets. Only your user can read the file. Do not put
a secret in it.

## Kept results

To keep the last results of an ability, set `keepResults` in its contract:

```ts
export class WatchHosts extends Ability("watch-hosts", {
  // …
  keepResults: 20, // the last 20, for each project
}) {}
```

In a [workflow](workflows.md#the-parts-of-the-file), it is a line at the top of the file: `keepResults: 20`.

`read-results` returns the time, the input and the output of the last calls that did not fail:

```sh
suco run read-results --input '{"ability":"watch-hosts","limit":5}'
```

Another ability can call `read-results`, if it lists it in `uses`. `suco state watch-hosts` shows the state
and the results, and `--clear` removes both.

- **Results are plain text on your disk.** Suco hides the [declared secrets](secrets.md) in them, and
  nothing else. Do not keep results that have personal data.
- All kept results of one ability have at most 1.5 MB. Suco removes the oldest first, and does not keep a
  result that is larger than that.
- If Suco cannot keep a result, there is a warning in the log. The ability does not fail.

In [Alchemy](alchemy.md), state and results are in the database of your program.
