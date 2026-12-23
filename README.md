# suco

Suco is a library of abilities for agents. An ability is a capability with an
Effect Schema for its input, output and errors. It can be small (ping a host) or
a workflow made of other abilities.

```sh
mise install
make deps
bun src/main.ts list                # find an ability
bun src/main.ts list ping           # find by words in names and descriptions
bun src/main.ts show check-hosts    # read its Schemas and the abilities it uses
bun src/main.ts run ping-host --input '{"host":"127.0.0.1"}'
```

Output is JSON on stdout. If an ability fails, its error is JSON on stderr and the
exit code is 1.

## Use it from an agent

Suco is a plugin for three agents. It gives them every ability as an MCP tool, and
a skill that says when to look for one. [Bun](https://bun.sh) 1.5 or later must be
on your `PATH`, and Git must have access to this repository.

| Agent       | Install                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------- |
| Claude Code | `claude plugin marketplace add aiconsultancy/suco`, then `claude plugin install suco@aiconsultancy` |
| Codex       | `codex plugin marketplace add aiconsultancy/suco`, then `codex plugin add suco@aiconsultancy`       |
| OpenCode    | `opencode plugin add github:aiconsultancy/suco`                                                     |

The first start installs the locked dependencies, which takes a few seconds.

For any other agent, `bun src/main.ts mcp` is the MCP server, over stdio:

```json
{ "command": "bun", "args": ["/path/to/suco/src/main.ts", "mcp"] }
```

Each tool carries read-only and destructive hints. Suco does not block or ask
for approval, so set the approval rules in your agent.

## Words

| Word      | Meaning                                                 | Where            |
| --------- | ------------------------------------------------------- | ---------------- |
| Ability   | The whole capability, such as `ping-host`               | `src/abilities/` |
| Contract  | What it takes, what it returns and how it fails         | `contract.ts`    |
| Behaviour | How it does the work                                    | `live.ts`        |
| Composite | An ability that calls other abilities, listed in `uses` | `check-hosts`    |
| Run       | One execution, linked to the run that called it         | `src/runs/`      |
| Catalogue | The abilities that agents and people can find           | `src/catalogue/` |

Runs are an [Alchemy Domain](https://www.npmjs.com/package/@alchemy.run/domain)
aggregate held in memory. `inspect-runs` shows them, and they are lost when the
process exits. There is no setting to keep them yet.

## Add an ability

```sh
bun src/main.ts run create-ability --input \
  '{"repository":".","name":"read-dns","description":"Look up the DNS records of a host."}'
```

This writes the contract, the behaviour and a test, and prints the next steps.
See [AGENTS.md](AGENTS.md) for the rules and `src/abilities/check-hosts` for a
composite.

## Develop

`make check` runs the typecheck, lint, format check and tests. `make hooks-install`
installs the Git hooks. `LOG_LEVEL` sets the minimum log level (default `Warn`).
An invalid value stops startup. Logs go to stderr.
