# Coding agents

Suco does not have these abilities built in. Add them first:

```sh
suco add coding-agents
```

These abilities start Claude Code, Codex or OpenCode with one task, without a conversation, and give the
result in one form for all three.

| Ability            | What it does                                                                      |
| ------------------ | --------------------------------------------------------------------------------- |
| `ask-coding-agent` | Asks a question about the files in a folder. The tools for writing are off        |
| `run-coding-agent` | Lets the agent change the files of a Git repository and run commands, without you |

**Each call uses your subscription or costs money.** So both abilities have the effect `destroys`, and your
agent can ask you first.

They need Linux or macOS, and `claude`, `codex` or `opencode` in the `PATH`. Suco was made for Claude Code
2.1.358, Codex 0.180.0 and OpenCode 2.3.0. Sign in to the agent yourself first, or give it a
[key](secrets.md). `suco show ask-coding-agent` lists the keys.

## Ask a question

```sh
suco run ask-coding-agent --input - <<'JSON'
{
  "agent": "codex",
  "folder": "/home/ana/shop",
  "task": "Review the last commit. List only real mistakes, each with its file and line."
}
JSON
```

```json
{
  "ok": true,
  "answer": "src/cart.ts:14 adds the discount two times.",
  "seconds": 74,
  "session": "0199a213-81c0-7800-8aa1-bbab2a035a53"
}
```

- **Use `--input -`, as here.** A text in `--input '…'` is in the arguments of the program, which other users of the
  computer can see, and in the history of your shell.
- The agent does not see your conversation, so write all that it must know in `task`. Do not write a key in it. The
  agent keeps the task and its answer in its own history, and sends them to the company of its model.
- `ok` is `true` only if the agent said that its turn ended well. It does not say that the answer is right.
- If `ok` is `false`, `problem` has the exit code, and a reason if Suco knows it. It does not have the text of the agent,
  because that can have a key in it.
- To go on by hand, give the `session` to `claude --resume`, `codex resume` or `opencode --session`.

**This is no sandbox.** Suco turns off what each agent lets it turn off, and this stays on:

| Agent       | What is off                                                                                | What stays on                                                                                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | All tools but `Read`, `Glob` and `Grep`. Your settings, hooks, MCP servers and skills      | The settings of your organization, with their hooks. The `CLAUDE.md` files                                                                                                                                                    |
| Codex       | Your `config.toml`, rules, hooks, apps and the web search                                  | Commands, in a sandbox of Codex that cannot write and has no network. They can read all your files. MCP servers, if the project is one that Codex trusts or if your organization sets them. The settings of your organization |
| OpenCode    | All tools but `read`, `glob` and `grep`. MCP servers, and the configuration of the project | Your own configuration, with its providers. Plugins and MCP servers, if a policy of yours or of your organization allows them                                                                                                 |

## Let it do a task

```sh
suco run run-coding-agent --input - <<'JSON'
{
  "agent": "claude",
  "folder": "/home/ana/shop",
  "task": "The test of the cart fails. Find out why, and correct the code.",
  "timeoutSeconds": 900
}
JSON
```

The result also has what Git says about the files:

```json
{
  "ok": true,
  "answer": "The discount was added two times. The test passes now.",
  "seconds": 212,
  "session": "550e8400-e29b-41d4-a716-446655440000",
  "files": [
    { "path": "notes.txt", "before": "??", "after": "??" },
    { "path": "src/cart.ts", "before": null, "after": " M" }
  ]
}
```

**Use it only in a folder that you trust.** The plugins and the settings of the project run together with the agent, and
they can see its key. The agent works without a question to you, can use the network, and can reach files outside of the
folder. This stays on:

| Agent       | What stays on                                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code | Hooks, plugins, MCP servers, skills and the web. In its mode `auto`, a second model checks most actions. That is no sandbox. If your account does not have this mode, Claude Code refuses most changes |
| Codex       | Hooks, plugins, apps and MCP servers, which run outside of its sandbox. Its commands run in the sandbox `workspace-write`. The web search is off                                                       |
| OpenCode    | Plugins, MCP servers, skills, the web and all commands. It refuses only what your rules would ask you                                                                                                  |

- The folder must be in a Git repository, so that you can see and undo the changes. Commit your own work first, or
  give the agent its own worktree.
- `before` and `after` are the two letters of `git status --porcelain`. `null` is a file that is as in the last commit. A
  file that is not `null` before had changes already, and the agent can have made more.
- `files` does not have what the agent committed, what Git ignores, or what is outside of the repository. If it is `null`,
  Git could not read the files after the run.

## Time, programs and variables

- After `timeoutSeconds`, Suco stops the agent, and the result has what it said until then. The default is 1800.
  Stopping can take some more seconds.
- When the agent ends, Suco also stops the programs that it left behind. **A program that leaves the process group of the
  agent can go on**, such as one that starts with `setsid`. The commands of an agent can do that.
- An agent that Suco started cannot start another one with Suco. This stops only the direct case. It is no limit for what
  you spend: an agent can also reach Suco in another way, for example through an MCP server that does not get its variables.
- The agent gets only `PATH`, `HOME`, `USER`, `TERM`, `TMPDIR`, `LANG`, `LC_*`, `XDG_*` and its own variables and keys, such as
  `CODEX_HOME`. `run-coding-agent` also gives it `SSH_AUTH_SOCK`, so that it can use your SSH keys. The agent can still
  read files with keys in your home folder.
- Suco hides a key of the agent in the result only if all of the key is there, and only if it has 8 characters or more.
- For OpenCode, sign in to a provider with `opencode auth login`. It does not get the key of a provider from a variable.
