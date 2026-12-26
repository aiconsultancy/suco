# Settings and files

## Environment variables

| Variable                      | What it does                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `SUCO_DATA`                   | Where Suco keeps [history, state and results](history.md#where-suco-keeps-the-history)         |
| `SUCO_TRACE`                  | Joins all calls in this shell in [one trace](traces.md#join-calls-in-one-trace)                |
| `SUCO_SESSION`                | Sets the session of the agent for the trace                                                    |
| `TRACEPARENT`                 | The trace of the caller, for a call without a name                                             |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Where Suco sends [traces and logs](traces.md)                                                  |
| `OTEL_TRACES_EXPORTER`        | `otlp` turns traces on                                                                         |
| `OTEL_LOGS_EXPORTER`          | `otlp` turns logs on                                                                           |
| `OTEL_EXPORTER_OTLP_TIMEOUT`  | How long a command waits for the collector, in milliseconds. The default is 500                |
| `LOG_LEVEL`                   | The lowest level that Suco logs. The default is `Warn`. Suco does not start with a wrong value |
| `CI`                          | On a build server without an agent, `suco trust` does [not ask](trust.md#when-suco-asks-you)   |
| `LINEAR_API_URL`              | Another address for the [Linear](linear.md) abilities                                          |

Each [secret](secrets.md) is a variable too, such as `LINEAR_API_KEY` and `GITHUB_TOKEN`.

## Files

| What                   | Linux                        | macOS                                            |
| ---------------------- | ---------------------------- | ------------------------------------------------ |
| Your abilities         | `~/.agents/abilities`        | `~/.agents/abilities`                            |
| Abilities of a project | `.agents/abilities`          | `.agents/abilities`                              |
| Your secrets           | `~/.config/suco/secrets.env` | `~/Library/Application Support/suco/secrets.env` |
| The state folder       | `~/.local/state/suco`        | `~/Library/Application Support/suco`             |

On Linux, `XDG_CONFIG_HOME` and `XDG_STATE_HOME` change the last two.

The state folder has:

| File or folder   | What it has                                                    | Does `SUCO_DATA` move it? |
| ---------------- | -------------------------------------------------------------- | ------------------------- |
| `history.sqlite` | The [run history](history.md)                                  | Yes                       |
| `state.sqlite`   | The [state and the kept results](state.md)                     | Yes                       |
| `trusted`        | The copies of the project abilities that [you trust](trust.md) | No                        |

You can delete each of these when Suco does not run. Suco then forgets what was in it.
