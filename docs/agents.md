# Use Suco from an agent

Suco is a plugin for Claude Code, Codex and OpenCode. The plugin gives the agent each ability as
an MCP tool, and a skill that says when to look for one. [Bun](https://bun.sh) 1.5 or later must
be on your `PATH`.

## Add the plugin

| Agent       | Commands                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------- |
| Claude Code | `claude plugin marketplace add aiconsultancy/suco`, then `claude plugin install suco@aiconsultancy` |
| Codex       | `codex plugin marketplace add aiconsultancy/suco`, then `codex plugin add suco@aiconsultancy`       |
| OpenCode    | `opencode plugin add github:aiconsultancy/suco`                                                     |

Restart the agent after that.

The first start installs the locked dependencies, which takes a few seconds. On Linux and macOS,
Suco then compiles itself in the background, to a file of about 170 MB in `node_modules/.suco` of
the plugin. Later starts use that file, and take about 0.05 seconds instead of 0.2. After an
update of Suco or Bun, the next start makes a new file and removes the old one. If this fails,
Suco runs from its source.

## Use another agent

`suco mcp` is an MCP server over stdio. [Install the command](../README.md#install-it-yourself),
and add this to the MCP settings of your agent:

```json
{ "command": "suco", "args": ["mcp"] }
```

If the agent does not find `suco`, use the full path that `command -v suco` prints.

> **Do not start Suco from source in the folder of another project**, as in
> `bun /path/to/suco/packages/cli/src/main.ts`. Bun reads `.env`, `bunfig.toml` and
> `tsconfig.json` from the folder that it starts in. The project could then run its own code in
> Suco, or change where your keys go. The `suco` command and the plugins prevent that.

## What the agent sees

- **Tools.** Each ability is a tool, and has a read-only or a destructive hint. Suco does not ask
  for approval itself. Set in your agent which tools it can use without a question.
- **Your own abilities, by name.** At the start of a session, Suco tells the agent the name, the
  input and the description of each ability of yours and of the project, up to 4,096 characters.
  The agent then knows them without a search.
- **The tool `code`.** It runs a [program that combines abilities](code.md).

A tool name in MCP cannot have a `/`. So the agent sees an ability with a
[namespace](add.md#namespaces), such as `laranja/say-hello`, as `laranja_say-hello`.

## Remind agents that do not have the plugin

The plugin changes no file of your project. An agent without the plugin, such as one in the cloud
or that of a colleague, does not know that your project uses Suco. To tell it, put a reminder in
the `AGENTS.md` of the project:

```sh
suco remind                     # show the change
suco remind --write             # make the change
suco remind --remove --write    # take the reminder out again
```

The reminder is between the lines `<!-- suco:start -->` and `<!-- suco:end -->`. After an update of
Suco, run `suco remind --write` again. It changes only the text between these lines.

Claude Code reads `CLAUDE.md`. If your project has one that does not import `AGENTS.md`, the
output has a `note` that says what to add.
