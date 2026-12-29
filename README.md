# Suco

Suco gives AI agents reusable tools called **abilities**. Like Unix
commands, they do one job and work together. Each ability declares its
input, output and errors. Suco checks the values that pass between them.

**“Tell me when a new alert fires, include what’s wrong in Kubernetes,
and don’t page me again for the same problem.”**

The [alert workflow](docs/architecture.md) reads Prometheus, compares
alert labels with the last run and checks the affected namespaces. It
sends one private notification through ntfy if anything is new.
The agent makes one call. The raw API responses stay out of its context.
You can inspect each step in the [run history](docs/history.md).

**[Read the documentation](https://aiconsultancy.github.io/suco/)**, or look in the
**[abilities catalogue](https://aiconsultancy.github.io/suco/catalogue.html)**.

## Let your agent install it

Give this prompt to your coding agent:

```text
Install and set up Suco for me: https://github.com/aiconsultancy/suco
It gives you abilities as tools, with a checked input, output and errors.

1. Suco needs Bun 1.5 or later. Check `bun --version`. If Bun is missing or too old, ask me
   before you install or update it (https://bun.sh).
2. Install the command: `bun add -g github:aiconsultancy/suco`
   If the shell does not find `suco`, the folder that `bun pm bin -g` prints is not on my
   PATH. Ask me before you change the settings of my shell.
3. Add the plugin to yourself. Run only the line for the agent that you are:
   - Claude Code: `claude plugin marketplace add aiconsultancy/suco && claude plugin install suco@aiconsultancy`
   - Codex: `codex plugin marketplace add aiconsultancy/suco && codex plugin add suco@aiconsultancy`
   - OpenCode: `opencode plugin add github:aiconsultancy/suco`
   - Another agent: add an MCP server over stdio to your settings, with the full path of
     `suco` as the command and `mcp` as its argument.
4. Check it: `suco run ping-host --input '{"host":"127.0.0.1"}'` prints `"reachable": true`.
5. Tell me what you changed, and that your new tools are there after I restart you.

If a step fails, show me the error. Do not work around it.
```

## Install it yourself

You need [Bun](https://bun.sh) 1.5 or later. To install or update the `suco` command:

```sh
bun add -g github:aiconsultancy/suco
```

If your shell does not find `suco`, add the folder that `bun pm bin -g` prints to your `PATH`.

There are two other ways:

- `mise use -g github:aiconsultancy/suco` installs one file that does not need Bun. It works on
  macOS, and on Linux with glibc.
- `npm install -g @aiconsultancy/suco` installs Suco from npm. It needs Bun.

Then [add the plugin to your agent](docs/agents.md).

## Check the installation

```sh
suco list ping           # find abilities by words in their names and descriptions
suco show ping-host      # read the input, the output and the errors
suco run ping-host --input '{"host":"127.0.0.1"}'
```

The last command prints:

```json
{ "host": "127.0.0.1", "reachable": true }
```

Suco prints the output as JSON on stdout. If an ability fails, Suco prints the error as JSON on
stderr, and the exit code is 1. Suco also refuses an input field that the ability does not have,
so you notice a misspelt name.

## Where to go next

| You want to                                 | Read                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| Give the abilities to your agent            | [Use Suco from an agent](docs/agents.md)                                 |
| Know the words that Suco uses               | [Concepts](docs/concepts.md)                                             |
| Call several abilities in one short program | [Combine abilities in code](docs/code.md)                                |
| Make an ability                             | [Write an ability](docs/write.md) and the [examples](examples/README.md) |
| Join abilities without code                 | [Workflows](docs/workflows.md)                                           |
| Use abilities that other people wrote       | [Add abilities](docs/add.md)                                             |
| Change Suco                                 | [Develop Suco](docs/develop.md)                                          |

The [documentation](https://aiconsultancy.github.io/suco/) has all pages, with a search. The same pages are in
[`docs/`](docs/README.md).

## Licence

[Apache License 2.0](LICENSE)
