# Commands

| Command                     | What it does                                                                                                           |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `suco list [words]`         | Lists the abilities that match each word, or all of them                                                               |
| `suco show <ability>`       | Shows the contract of an ability, and the abilities that it uses                                                       |
| `suco run <ability>`        | Runs an ability, and prints its output as JSON                                                                         |
| `suco code <program>`       | Runs a [JavaScript program](code.md) that calls abilities                                                              |
| `suco state <ability>`      | Shows or clears what an ability [remembers](state.md) in this project                                                  |
| `suco add <source> [names]` | [Adds or updates](add.md) abilities, of Suco or from a Git repository                                                  |
| `suco trust <names>`        | [Trusts abilities](trust.md), or approves [state settings](state.md#choose-remote-storage-for-a-project) without names |
| `suco share`                | Checks the abilities of this repository, and [writes the index](share.md) for others                                   |
| `suco remind`               | [Reminds agents](agents.md#remind-agents-that-do-not-have-the-plugin) of Suco in `AGENTS.md`                           |
| `suco daemon`               | Manages the [daemon](daemon.md) and its active runs                                                                    |
| `suco service`              | Lists or adds [event services](daemon.md#connect-a-service)                                                            |
| `suco mcp`                  | Starts the [MCP server](agents.md#use-another-agent), over stdio                                                       |

## Flags of a command

| Command                                           | Flag                    | What it does                                                                     |
| ------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------- |
| `suco run`                                        | `--input <json>`        | The input. The default is `{}`. With `-`, Suco reads it from stdin               |
| `suco run`, `suco code`                           | `--trace <name>`        | Joins all calls with this name in [one trace](traces.md#join-calls-in-one-trace) |
| `suco run`, `suco code`                           | `--session <id>`        | Sets the session of the agent for the trace                                      |
| `suco run`, `suco code`, `suco mcp`, `suco state` | `--state <address>`     | Selects [remote storage](state.md#choose-remote-storage-for-a-project)           |
| `suco run`, `suco code`, `suco mcp`, `suco state` | `--project-name <name>` | Sets the project name for remote state                                           |
| `suco state`                                      | `--clear`               | Forgets the state and the kept results                                           |
| `suco add`                                        | `--project`             | Adds them to [this project](add.md#add-them-to-a-project), and not only for you  |
| `suco remind`                                     | `--write`               | Changes the file. Without this, Suco only shows the change                       |
| `suco remind`                                     | `--remove`              | Takes the reminder out again                                                     |

**Use `--input -` for an input that is private.** Other users of the computer can see the arguments of a
command, but not its stdin:

```sh
suco run ping-host --input - <<'JSON'
{ "host": "127.0.0.1" }
JSON
```

## Flags of each command

| Flag                    | What it does                                                                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--help`                | Shows help for the command                                                                                                                                      |
| `--version`             | Shows the version of Suco                                                                                                                                       |
| `--log-level <level>`   | Sets the lowest level that the command logs, such as `debug`. For the start of Suco and for [telemetry](traces.md), set the variable [`LOG_LEVEL`](settings.md) |
| `--completions <shell>` | Prints a completion script for `bash`, `zsh`, `fish`, `powershell`, `sh` or `pwsh`                                                                              |
| `--wizard`              | Asks you for each argument and flag                                                                                                                             |

## Output

- Suco prints the output as JSON on stdout, and the exit code is 0.
- If a command fails, Suco prints the error as JSON on stderr, and the exit code is 1. `_tag` names the error.
- If an ability fails with one of its own errors, `_tag` is `AbilityFailed`, and `error._tag` names the error of
  the ability.
- A wrong flag, or a wrong setting at the start, gives a text on stderr and not JSON. The exit code is 1 too.
- Logs go to stderr.
