# Run history

Suco records each run: its name, its start time, its outcome, the session of the agent, and the
abilities that it called. It does not record the input or the output, unless the ability
[keeps its results](state.md#kept-results).

## See the latest runs

`inspect-runs` shows the last five runs, with every step:

```sh
suco run inspect-runs --input '{"ability":"check-hosts"}'
suco run inspect-runs --input '{"trace":"release-2.4","limit":20}'
```

You can ask for the runs of an ability, of the session of an agent, or of a
[name that joins calls](traces.md#join-calls-in-one-trace).

## Where Suco keeps the history

With [a bucket](state.md#share-state-in-a-bucket), `SUCO_DATA` sets only where Suco keeps history.
Otherwise, `SUCO_DATA` sets where Suco keeps the history, the state and the kept results:

| `SUCO_DATA`      | Where                                                                              |
| ---------------- | ---------------------------------------------------------------------------------- |
| Not set or empty | In your [state folder](settings.md#files). On Linux, this is `~/.local/state/suco` |
| An absolute path | In that folder. If Suco cannot use it, Suco stops                                  |
| `memory`         | In memory. It is lost when the process exits                                       |

The history is in the file `history.sqlite`. Several processes can use the same folder.

The file keeps about 20 MB, which is about 70,000 runs if you count each step. Then Suco forgets the
oldest runs, but not a run that has not ended. If a process was killed, its run stays `running`. After
a day, Suco can forget that run too. With `memory`, the limit is the same.

## What happens if the history fails

The history never delays an ability, and never makes one fail. Suco writes it in the background:

- If Suco cannot record a run, there is a warning in the log.
- A command exits after its history is written. If another process locks the file for more than one
  second at that moment, or if you stop the command again, the rest of its history is lost.
- `inspect-runs` waits up to three seconds for the history to be up to date, and then fails.

## Old files

An older Suco used `history-1.sqlite`, or a higher number, and `history.lock`. Suco does not read or
delete these files. You can delete them when no older Suco runs.
