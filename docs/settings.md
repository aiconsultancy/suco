# Settings and files

## Environment variables

| Variable                      | What it does                                                                                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUCO_STATE`                  | [Bucket for state and kept results](state.md#share-state-in-a-bucket), such as `s3://my-bucket/suco`                                                                   |
| `SUCO_PROJECT`                | Project name in the bucket instead of the name from Git `origin`                                                                                                       |
| `SUCO_DATA`                   | Where Suco keeps [history, state and results](history.md#where-suco-keeps-the-history)                                                                                 |
| `SUCO_TRACE`                  | Joins all calls in this shell in [one trace](traces.md#join-calls-in-one-trace)                                                                                        |
| `SUCO_SESSION`                | Sets the session of the agent for the trace                                                                                                                            |
| `TRACEPARENT`                 | The trace of the caller, for a call without a name                                                                                                                     |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Where Suco sends [traces and logs](traces.md)                                                                                                                          |
| `OTEL_TRACES_EXPORTER`        | `otlp` turns traces on                                                                                                                                                 |
| `OTEL_LOGS_EXPORTER`          | `otlp` turns logs on                                                                                                                                                   |
| `OTEL_EXPORTER_OTLP_TIMEOUT`  | How long a command waits for the collector, in milliseconds. The default is 500                                                                                        |
| `LOG_LEVEL`                   | The lowest level that Suco logs: `All`, `Trace`, `Debug`, `Info`, `Warn`, `Error`, `Fatal` or `None`. The default is `Warn`. With any other value, Suco does not start |
| `CI`                          | On a build server without an agent, `suco trust` does [not ask](trust.md#when-suco-asks-you)                                                                           |
| `GRAFANA_URL`                 | The address of your [Grafana](grafana.md)                                                                                                                              |
| `BROWSER_PASSWORD_SITE`       | The website where a [browser](browser.md#sign-in) may fill in `BROWSER_PASSWORD`                                                                                       |
| `CHROME_PATH`                 | The program of the browser for the [browser](browser.md) abilities                                                                                                     |
| `HOME_ASSISTANT_URL`          | The address of your [Home Assistant](home-assistant.md)                                                                                                                |
| `LETSENCRYPT_FOLDER`          | Where the certificates and keys of the [Let's Encrypt](letsencrypt.md) abilities are                                                                                   |
| `LETSENCRYPT_DNS`             | The [DNS](letsencrypt.md#show-that-the-names-are-yours) that proves that the names are yours                                                                           |
| `LETSENCRYPT_URL`             | Another ACME server for the [Let's Encrypt](letsencrypt.md) abilities                                                                                                  |
| `LINEAR_API_URL`              | Another address for the [Linear](linear.md) abilities                                                                                                                  |
| `PROMETHEUS_URL`              | The address of your [Prometheus](prometheus.md)                                                                                                                        |

Each [secret](secrets.md) is a variable too, such as `LINEAR_API_KEY` and `GITHUB_TOKEN`.

## Files

| What             | Linux                        | macOS                                            | Windows                           |
| ---------------- | ---------------------------- | ------------------------------------------------ | --------------------------------- |
| Your abilities   | `~/.agents/abilities`        | `~/.agents/abilities`                            | `%USERPROFILE%\.agents\abilities` |
| Your secrets     | `~/.config/suco/secrets.env` | `~/Library/Application Support/suco/secrets.env` | `%APPDATA%\suco\secrets.env`      |
| The state folder | `~/.local/state/suco`        | `~/Library/Application Support/suco`             | `%LOCALAPPDATA%\suco`             |

The abilities of a project are in `.agents/abilities` at its top level, on each system.

If `XDG_CONFIG_HOME` is an absolute path, your secrets are in `suco/secrets.env` in that folder, on each
system. In the same way, `XDG_STATE_HOME` moves the state folder.

The state folder has:

| File or folder   | What it has                                                    | Does `SUCO_DATA` move it? |
| ---------------- | -------------------------------------------------------------- | ------------------------- |
| `history.sqlite` | The [run history](history.md)                                  | Yes                       |
| `state.sqlite`   | The [state and the kept results](state.md)                     | Yes                       |
| `trusted`        | The copies of the project abilities that [you trust](trust.md) | No                        |

You can delete each of these when Suco does not run. Suco then forgets what was in it.
