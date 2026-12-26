# suco

Suco is a library of abilities for agents. An ability is a capability with an
Effect Schema for its input, output and errors. It can be small (ping a host) or
a workflow made of other abilities.

## For your agent

Give this prompt to your coding agent, and it installs Suco for you:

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

## Install

```sh
bun add -g github:aiconsultancy/suco   # install or update the `suco` command
suco list                # find an ability
suco list ping           # find by words in names and descriptions
suco show check-hosts    # read its Schemas and the abilities it uses
suco run ping-host --input '{"host":"127.0.0.1"}'
```

You need [Bun](https://bun.sh) 1.5 or later. If your shell does not find `suco`, add the folder that `bun pm bin -g` prints to your `PATH`.

There are two more ways to install Suco:

- `mise use -g github:aiconsultancy/suco` installs one file that needs no Bun, on macOS and
  on Linux with glibc.
- `npm install -g @aiconsultancy/suco` installs it from npm. It needs Bun too.

Output is JSON on stdout. If an ability fails, its error is JSON on stderr and the
exit code is 1. An input field that the ability does not have is an error too, so a misspelt
name does not go unnoticed.

## Use it from an agent

Suco is a plugin for three agents. It gives them every ability as an MCP tool, and
a skill that says when to look for one. [Bun](https://bun.sh) 1.5 or later must be
on your `PATH`.

| Agent       | Install                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------- |
| Claude Code | `claude plugin marketplace add aiconsultancy/suco`, then `claude plugin install suco@aiconsultancy` |
| Codex       | `codex plugin marketplace add aiconsultancy/suco`, then `codex plugin add suco@aiconsultancy`       |
| OpenCode    | `opencode plugin add github:aiconsultancy/suco`                                                     |

The first start installs the locked dependencies, which takes a few seconds. On Linux
and macOS it also compiles Suco in the background, to a file of about 170 MB in
`node_modules/.suco` of the plugin. Later starts use that file and take about 0.05
seconds in place of 0.2. After an update of Suco or Bun, the next start makes a new file
and removes the old one. If this fails, Suco runs from source.

For any other agent, `suco mcp` is the MCP server, over stdio:

```json
{ "command": "suco", "args": ["mcp"] }
```

If the agent does not find `suco`, give it the full path, which `command -v suco` prints.

Do not start Suco as `bun /path/to/suco/packages/cli/src/main.ts` in the folder of another project. Bun
reads `.env`, `bunfig.toml` and `tsconfig.json` from the folder that it starts in, so the
project could run its own code in Suco or change where your keys go. The `suco` command and
the plugins prevent that.

Each tool carries read-only and destructive hints. Set the approval rules in your agent.

At the start of a session, Suco tells the agent the name, the input and the description of each
ability of yours and of the project, as long as they fit in 4,096 characters. So the agent knows
them without a search, as it knows the description of a skill.

### Remind agents that work without the plugin

The plugin tells its agent about Suco at the start of each session, and changes no file of your project. An
agent without the plugin, for example in the cloud or of another person, does not know that
your project uses Suco. For these, put a reminder in the `AGENTS.md` of the project:

```sh
suco remind                     # show the change
suco remind --write             # do it
suco remind --remove --write    # take it out again
```

This adds two lines between `<!-- suco:start -->` and `<!-- suco:end -->`. Run it again after
an update of Suco: it changes only what is between these markers, and nothing if the text is
the same. Suco never does this by itself. If Claude Code does not read your `AGENTS.md`,
because there is a `CLAUDE.md` that does not import it, `note` says what to add.

## Combine abilities in code

An agent can combine abilities in a short JavaScript program, with loops, filters and
parallel calls. It uses the MCP tool `code`. You can do the same in a terminal:

```sh
suco code '
  const hosts = ["github.com", "example.org", "example.invalid"];
  const answers = await Promise.all(hosts.map((host) => tools["ping-host"]({ host })));
  return hosts.filter((_, i) => !answers[i].reachable);
'
```

This gives `{ "value": ["example.invalid"] }`. `suco code -` reads the program from stdin.

- `search("")` lists the abilities. `search("words")` gives the contracts that match.
- If an ability fails, `catch (e)` gives `e._tag` and the fields of the error.
- A program can only call abilities. It has no files, network, packages or timers.
- It cannot call an ability with the effect `destroys`, such as `replace-file`. The agent
  calls that one as its own tool, so that it can ask you.
- It stops after 5 seconds without an ability that runs, or after one hour. The output can
  be 1 MB.
- `inspect-runs` with `{"ability":"code"}` shows what the latest programs called. Suco does
  not keep their text.

[Examples](https://github.com/aiconsultancy/suco/blob/main/examples/README.md) has more programs, and abilities that use each other.

## Words

| Word      | Meaning                                                   | Where                          |
| --------- | --------------------------------------------------------- | ------------------------------ |
| Ability   | The whole capability, such as `ping-host`                 | `providers/<name>/src/`        |
| Contract  | What it takes, what it returns and how it fails           | `contract.ts`                  |
| Behaviour | How it does the work                                      | `live.ts`                      |
| Composite | An ability that calls other abilities, listed in `uses`   | `check-hosts`                  |
| Provider  | The abilities of one area, and the client that they share | `providers/`                   |
| Run       | One execution, linked to the run that called it           | `packages/core/src/runs/`      |
| Catalogue | The abilities that agents and people can find             | `packages/core/src/catalogue/` |
| Namespace | Who an added ability is from, as in `laranja/say-hello`   | `packages/library/`            |
| Workflow  | An ability of steps in a YAML file, without code          | `packages/workflows/`          |

## Run history

Suco keeps the name, start time and outcome of each run, and the session and the name of
its call, but not its input or output, unless the ability [keeps its results](#kept-results). `inspect-runs` shows the last five runs with every step, of an ability, of a session of an agent, or of a [name that joins calls](#traces-and-logs):

```sh
suco run inspect-runs --input '{"ability":"check-hosts"}'
suco run inspect-runs --input '{"trace":"release-2.4","limit":20}'
```

`SUCO_DATA` sets where the history and the state of abilities are kept:

| `SUCO_DATA`      | History and state                                               |
| ---------------- | --------------------------------------------------------------- |
| Not set or empty | In your state directory. On Linux this is `~/.local/state/suco` |
| An absolute path | In that directory. Suco stops if it cannot use it               |
| `memory`         | Lost when the process exits                                     |

Several processes can use the same directory. Suco writes the history in the
background, so a slow or broken disk does not delay an ability or make it fail.
A run that Suco cannot record gives a warning in the log. A command exits when its
history is written. If another process locks the history for more than a second at
that moment, or you stop the command again, the rest of its history is lost.
`inspect-runs` fails if the history is not up to date in three seconds.

The history is in `history.sqlite`. It keeps about 20 MB, which is 70,000 runs with
each step counted, and then forgets the oldest, but not one that still runs. With
`memory` the limit is the same. A run stays `running` if its process was killed. After
a day, it can be forgotten like the others.

An older Suco used `history-1.sqlite`, or a higher number, and `history.lock`. Suco
does not read or delete these files. You can delete them when no older Suco runs.

Suco keeps the state of each run as one row. A run starts once, and ends once after that: the
statements that keep it refuse each other change.

## Traces and logs

Suco can send what it does to a tool for [OpenTelemetry](https://opentelemetry.io), such as Jaeger
or the dashboard of [Aspire](https://aspire.dev). Set the standard variables:

```sh
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
export OTEL_TRACES_EXPORTER=otlp
suco run check-hosts --input '{"configPath":"hosts.json","reportPath":"report.json"}'
```

An ability, with all that it calls, is one trace. Each call has its time, its effect, and the name
of the error if it failed. **There are no inputs, outputs, addresses, paths or messages in a
trace.** All names in it come from code: of Suco, or of the author of an ability. With
`OTEL_LOGS_EXPORTER=otlp`, Suco also sends its log, which does have texts.

To join separate calls in one trace, give each the same name:

```sh
suco run ping-host --input '{"host":"example.com"}' --trace release-2.4
suco run ping-host --input '{"host":"example.org"}' --trace release-2.4
```

An agent does this with the field `_suco`, which each ability takes beside its own input:
`{"host":"example.com","_suco":{"trace":"release-2.4"}}`. For the abilities in a program, it gives
the field to `code` itself. For a whole shell, set `SUCO_TRACE`. A call with a name is always sampled,
if `OTEL_TRACES_SAMPLER` asks the parent.

The same name in another session is another trace. Suco finds the session of OpenCode, Codex and
Claude Code by itself. `--session`, `session` in `_suco`, or `SUCO_SESSION` sets another one.
Without a session, the name counts for one day in one project. The name and the session are in the
trace, so do not put a secret in them. If a call has no name, Suco takes the trace of the agent or of
the variable `TRACEPARENT`, if there is one.

To see them on your computer, start the dashboard of Aspire, and open http://localhost:18888:

```sh
docker run --rm -p 127.0.0.1:18888:18888 -p 127.0.0.1:4318:18890 \
  -e ASPIRE_DASHBOARD_UNSECURED_ALLOW_ANONYMOUS=true mcr.microsoft.com/aspire/dashboard
```

A problem with the telemetry never stops an ability. If the collector does not answer, a command
waits for half a second, or as long as `OTEL_EXPORTER_OTLP_TIMEOUT` says. `LOG_LEVEL=Debug` shows
why nothing arrives. Suco sends by HTTP. If the variables ask for gRPC, it sends nothing.

## Kept results

An ability can keep what it returned, so that a later session or another ability can use it:

```ts
export class WatchHosts extends Ability("watch-hosts", {
  // …
  keepResults: 20, // the last 20, for each project
}) {}
```

```sh
suco run read-results --input '{"ability":"watch-hosts","limit":5}'
```

`read-results` gives the time, input and output of the last calls that did not fail. Another
ability can use it like each other one, in its `uses`. The results are beside the state of
the ability: in `SUCO_DATA`, or in the database of an Alchemy program.
`suco state watch-hosts` shows both, and `--clear` removes both.

- They are plain text on your disk. [Declared secrets](#secrets) are hidden in them, but
  nothing else is. So do not keep results that have personal data.
- All kept results of one ability have at most 1.5 MB. The oldest go first. A larger result
  is not kept.
- If a result cannot be kept, there is a warning in the log, and the ability does not fail.

## Your own abilities

Suco also loads the abilities in `~/.agents/abilities`, for all your projects. Each
has a folder with its name, and two files, or [one without code](#workflows):

```ts
// ~/.agents/abilities/say-hello/contract.ts
import { Schema } from "effect";
import { Ability } from "suco";

export class SayHello extends Ability("say-hello", {
  description: "Say hello to somebody.",
  effect: "reads",
  input: { name: Schema.String },
  output: { text: Schema.String },
}) {}
```

```ts
// ~/.agents/abilities/say-hello/live.ts
import { Effect } from "effect";
import { SayHello } from "./contract.ts";

export const SayHelloLive = SayHello.live(
  Effect.succeed(({ name }) => Effect.succeed({ text: `Hello ${name}` })),
);
```

An ability can import `effect`, `effect/encoding`, `effect/http`, `effect/process`, `suco`
and `suco/commands`. Its `makeRun` runs a program and gives what it prints, and `makeExecute` can also
give the program a stdin and a folder, and gives its exit code. To use an ability
of Suco, copy the `import` that `suco show ping-host` gives, which has the ability and its
errors. To use one of yours, import it from `../<name>/contract.ts`. An ability cannot use npm packages, and Suco does not download
them. It must not write to stdout, for example with `console.log`, because Suco sends
its results there.

**Suco runs the code of each folder at each start, with your rights.** So put only
abilities there that you trust. If one does not work, Suco leaves it out with a
warning, and the others still work. Your ability cannot replace one of Suco.

### Workflows

If an ability only joins others, it needs no code. Put its steps in a `workflow.yaml` or a
`workflow.jsonc`, in place of the two files:

```yaml
# ~/.agents/abilities/find-down-hosts/workflow.yaml
description: Which of these hosts do not answer?
input:
  hosts: { type: array, items: { type: string } }
steps:
  - id: down
    each: { $from: input.hosts }
    as: host
    atOnce: 8
    steps:
      - id: ping
        run: ping-host
        with: { host: { $from: host } }
        catch:
          PingUnavailable: { output: { reachable: false } }
      - id: answer
        match: { $from: ping.reachable }
        cases:
          - matches: false
            output: { $text: [{ $from: host }, " does not answer"] }
        else: skip
    output: { $from: answer }
output:
  down: { $from: down }
```

| Part                     | What it does                                                                                                      |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `input`                  | The type of each input, as in JSON Schema. A caller can leave out one that has a `default`                        |
| `run`, `with`, `catch`   | Calls an ability. `catch` has the steps and the output for an error of it, which has the name `error` there       |
| `each`, `as`, `atOnce`   | Does its steps for each item of a list, one after the other, or `atOnce`                                          |
| `match`, `cases`, `else` | Takes the first case that fits. `else` is a block, or `skip`                                                      |
| `matches`                | The fields that must be equal, or `$in`, `$not`, `$exists`, `$lt`, `$lte`, `$gt`, `$gte`                          |
| `$from`, `$text`         | A value of the input or of an earlier step, and a text of several parts. For data with such a key, write `$$from` |

Each step has an `id`, which names what it gives. The `output` of a workflow has fields, and one whose
value is missing is left out.

The abilities that it can call are those of Suco, and those in the folders beside it, also other
workflows. The rest of its contract comes from them: the output, the errors, the secrets and the effect.

**Suco checks a workflow before it runs.** A wrong name, a wrong type or a value that can be missing
is a problem with its place, such as `steps[0].with.host: a number is not a text`. What Suco cannot know
before, such as the content of a config file, it checks when the step runs. Then the workflow ends
with the error `StepRefused`.

There is no code in a workflow, and Suco never reads a value from outside as a part of it. If you
need to calculate something, write an ability for it, and call that one.

### Find work that agents repeat

```sh
suco run find-repeated-work --input '{"days":30}'
```

This reads the history of Claude Code, Codex and OpenCode on this computer. It gives the
series of commands that agents did at least five times in that period, such as `git add` →
`git commit` → `git push`. The one that would save the most calls comes first. An agent can
use this to offer you a new ability.

A command can have a secret or the name of a customer in it. So the result has only names from
a fixed list in Suco, such as `git push` or `docker build`. For another script of `make` or
`npm run` it gives `make …` or `npm run …`, and it leaves out programs that are not in the list.
Suco sends nothing from the history to others, but your agent sees the result.

It reads the usual folders in your home folder only. If it cannot read all the history of an
agent, `unreadable` has the name of that agent.

### Add abilities from a Git repository

```sh
suco add owner/repo                # add all its abilities
suco add owner/repo say-hello      # add one, and those that it uses
suco add owner/repo#v1.2.0         # a branch, a tag or a full commit
suco add git@github.com:owner/private-repo.git
```

The owner of the repository comes before the name, so abilities with the same name from
two people work side by side:

```sh
suco add laranja/tools
suco run laranja/say-hello --input '{"name":"you"}'
```

This is the **namespace**. It is the owner in lower case, without the host: `laranja` on GitHub
and `laranja` on GitLab have the same one. The `~` before a user of SourceHut is left out. If
the owner has another character that is not a letter, a digit or a single hyphen, `add` stops.
Then clone the repository, and add its path. Your own abilities, those of a project and those
from a path on your computer have none.

The name of an MCP tool cannot have a `/`, so an agent sees `laranja_say-hello`. To use one in
your own ability, import `../laranja/say-hello/contract.ts`.

Suco copies them to `~/.agents/abilities/<owner>`, with the exact commit in `.origin.json`. Run
the same command again to update them. It does not replace an ability that you made or changed.
To remove one, delete its folder. An agent that is already connected sees the change after it
starts Suco again. An older Suco added them without a namespace: delete such a folder, and add
the ability again.

`add` does not run their code, but **the next start of Suco does, with your rights**. So
read them before you add them.

### Share your abilities

Put their folders in `abilities/` or `.agents/abilities/` of a Git repository, or at its top
level. Everybody who can read the repository can `add` them. To let others find them too, do
this in the repository:

```sh
suco share
```

`share` runs the code of the abilities, and checks each of them:

- it loads, and `add` would accept it
- its description is one line of 20 to 600 characters, because others choose it by this text
- the repository has a licence file

If all is right, it writes `abilities.json`: the name, description, effect and secrets of each
ability. Then commit that file, push it to GitHub, and give the repository the topic
`suco-abilities` there. Suco does not do these last steps for you.

### Share code between abilities

In a collection you publish, put shared code in a sibling folder whose name starts
with an underscore, such as `abilities/_messages/en.ts`. Import it from an ability
with `import { greeting } from "../_messages/en.ts"`. Use the same naming rules
as for abilities after the underscore. Choose a distinct name within your namespace.

`suco add` follows static imports and copies each required helper folder in full.
Helpers can use other helpers. They have the same import restrictions as abilities
and run with the same permissions. They do not appear in the index or as tools.
When a helper changes, update all its installed consumers together. Running
`suco add owner/repo` updates the collection. `suco trust` also copies the helpers of an
ability. If one of them changes, Suco asks you to trust the ability again.

### Find abilities of other people

```sh
suco run find-shared-abilities --input '{"query":"rss"}'
```

This reads `abilities.json` of the repositories on GitHub that have the topic
`suco-abilities`, at most 100 of them, and gives at most 50 abilities. It does not run their
code. To also find private repositories, set the [secret](#secrets) `GITHUB_TOKEN` to a token
that can read them.

Everybody can give a repository this topic, and nobody checks the abilities or their texts. So
read the code before you add one.

### Abilities of a project

A project can have abilities in `.agents/abilities` at its top level, for all who work on
it. Make one in the top folder of the project, or let your agent do it:

```sh
suco run create-ability --input \
  '{"repository":".","name":"check-release","description":"Say if this project is ready for a release."}'
```

It writes a contract and a behaviour that work, but only as an example, and prints the next
steps. The
[examples](https://github.com/aiconsultancy/suco/blob/main/examples/README.md) show abilities that read files, run a program and use others.

Everybody who can change the project can change them, so **Suco does not run one
before you trust it**. Until then, each start gives a warning. Read its files, and then
do this in the folder of the project:

```sh
suco trust say-hello
```

This also trusts the abilities and helpers of the project that it imports, and names them. Suco
makes its own copy of
these files in your state directory, which is `~/.local/state/suco/trusted` on Linux, and
loads only that copy. If a file in the project changes, the ability stops until you trust
it again. You trust an ability once for all worktrees of a repository.

**Trust is guidance, and not a guarantee.** It helps you and your agent to look at code before it
runs, and Suco does its best to notice when you should. It is not a sandbox: a trusted ability
has your rights, and can start other programs and files, also those of the project. So look for
that when you read it. An agent has your rights too, so it can go around all of this.

- **Somebody else committed the code:** `suco trust` asks you, in your terminal. For an agent it
  fails with `TrustNotConfirmed`, and tells it to give you the command. This also counts for
  code that the ability imports, and for a file that you or your agent changed after them.
- **You trust it already, and it did not change:** `suco trust` does not ask again. So an agent can
  write an ability that uses it.
- **Nobody committed it yet, or only you did:** `suco trust` does not ask. Suco tells your agent
  to ask you first, unless it wrote all of it in the same session.
- **How Suco knows:** it compares the email addresses in the commits with `git config user.email`.
  This can be wrong. Everybody can write any address in a commit, and a copy of their code in a
  new folder has no commit.
- **On a build server:** if `CI` is set, and no agent runs the command, Suco does not ask.

If you want more than guidance, set your agent to ask you before it runs `suco trust`, or
`main.ts trust` of the plugin.

A project cannot replace an ability of Suco, or one of yours. If your home directory is
the project, its abilities are yours, and Suco runs them without this step.

## What an ability remembers

An ability can keep state between calls. `watch-hosts` remembers the last result of
each host, so it reports only what changed:

```sh
suco run watch-hosts --input '{"hosts":["127.0.0.1"]}'
suco state watch-hosts           # show what it remembers here
suco state watch-hosts --clear   # forget it
```

Each project has its own state. A project is a Git repository with all its
worktrees, or a directory that is not in a repository. If you move a project, its
abilities start without state. `show` gives `"scope": "user"` for an ability that
shares its state between all your projects.

The contract says what an ability remembers, and the handler gets it as its second argument:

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

export const CountCallsLive = CountCalls.live(
  Effect.succeed((_, state) =>
    // It gives the output, and then the new state. `state.get` only reads.
    state.modify(({ calls }) => [{ calls: calls + 1 }, { calls: calls + 1 }]),
  ),
);
```

State is in `state.sqlite`, in the directory that `SUCO_DATA` sets. It is plain text,
and only your user can read it. If Suco cannot read or write it, the ability fails
with `StateUnavailable`. With `memory`, the state is lost when the process exits.

## Secrets

An ability that needs a key says so in its contract, and `show <name>` lists it:

```ts
import { Effect, Redacted } from "effect";
import { Ability, SecretMissing } from "suco";

export class SendText extends Ability("send-text", {
  // …
  errors: [SecretMissing],
  secrets: { TEXT_TOKEN: "a token of the text service, from its settings" },
}) {}

export const SendTextLive = SendText.live(
  Effect.succeed(
    Effect.fn(function* ({ text }, { secrets }) {
      const token = yield* secrets.TEXT_TOKEN;
      // `Redacted.value(token)` is the text of it.
    }),
  ),
);
```

If a secret is not set, the ability fails with `SecretMissing`, which says what to set. All
other abilities still work. Set it in one of these places. The first one counts:

1. An environment variable with that name. A tool that sets variables for one command works
   too, such as `op run` of 1Password.
2. A line in `~/.config/suco/secrets.env`, such as `TEXT_TOKEN=abc`. Use this for an agent
   that you do not start from a shell. On macOS the file is in
   `~/Library/Application Support/suco`, and on Windows in `%APPDATA%\suco`. Only you must be
   able to read it: `chmod 600`.

In both places, the value can also be the address of a secret that you keep elsewhere, such as
`TEXT_TOKEN=op://Private/text service/token`:

| Address                                                                                                                        | Needs                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `op://<vault>/<item>/<field>`                                                                                                  | [`op`](https://developer.1password.com/docs/cli) of 1Password                     |
| `ref+vault://…`, `ref+awssecrets://…`, `ref+azurekeyvault://…` and [more](https://github.com/helmfile/vals#supported-backends) | [`vals`](https://github.com/helmfile/vals)                                        |
| `fnox://<name>`                                                                                                                | [`fnox`](https://fnox.jdx.dev), for example for a file that is encrypted with age |

- Install the tool and sign in to it first. Suco only calls it.
- Suco reads the secret when an ability uses it first, and keeps it in memory for five minutes. If the
  tool asks you something, you have one minute.
- `fnox://<name>` is in your own configuration of fnox, and never in one of the project, because
  that can run code. For another file, write `fnox://<absolute path of the file>#<name>`.

For another place, write a secret reader. It is an ability with an address as its input and the
secret as its output, and you trust and share it in the same way:

```ts
import { SecretReader } from "suco";

export class ReadPassSecret extends SecretReader("read-pass-secret", {
  description: "Read a secret at `pass://<name>` with pass.",
  scheme: "pass",
}) {}

export const ReadPassSecretLive = ReadPassSecret.live(
  Effect.map(makeExecute, (execute) =>
    Effect.fn(function* ({ address }) {
      const name = address.replace("pass://", "");
      // … `return { secret }`, or `yield* SecretNotRead.make({ reason })`
    }),
  ),
);
```

A `scheme` has only `a-z` and `0-9`. With `ref`, it also reads addresses such as `ref+vault://…`. Only
Suco calls a reader. Agents do not see it, and no other ability can use it.

In [Alchemy](#use-abilities-in-alchemy), a secret comes from the `secrets` of your stack.

Suco replaces the value of a declared secret with `<redacted>` in each result and error of the
ability that declares it, if it has eight characters or more. It cannot find one that the
ability has changed, for example to Base64 or to a number, and it does not look in logs or
in the message of a crash.

An ability has all your rights, so it can also read a secret that it does not declare. The
list tells you what you need, and does not protect you from the code.

## Scripts on your servers

`run-on-hosts` runs a shell script on one or more hosts over SSH, at the same time. It gives the exit
code and the output of each host. One that fails or does not answer does not stop the others:

```sh
suco run run-on-hosts --input - <<'JSON'
{
  "hosts": [
    { "name": "web", "address": "192.0.2.10", "user": "admin" },
    { "name": "backup", "address": "backup-alias" }
  ],
  "script": "df -h /",
  "timeoutSeconds": 30
}
JSON
```

- **It uses your `ssh`**, with your keys and your `~/.ssh/config`. It asks nothing, so a key with a
  password needs an agent.
- **It does not trust a new host by itself.** `acceptNewHostKey` trusts one that this computer does
  not know, and `hostKeys` takes only the keys that you give.
- **`sudo: true` runs the script as root**, with a `sudo` that needs no password.
- `failed` in the output has the names of the hosts that did not end with 0, or with one of
  `okExitCodes`. A workflow can go on only with `matches: { failed: [] }`.
- A host with `not reached` as its `problem` has an exit code of 255, which is what `ssh` gives if it
  cannot connect. So a script must not end with 255.
- After `timeoutSeconds`, 300 if you say nothing, Suco stops waiting. The script can then still run
  on the host.

A script can do anything, so the effect is `destroys`. If your own ability runs a script that only
reads, use `makeRunOnHost` of `suco/hosts`, and say `effect: "reads"` in its contract.

### Proxmox

`read-proxmox-inventory` lists the nodes, VMs, containers and storages of a Proxmox VE cluster, with
their state, size and load. It asks one node over SSH with `pvesh`, so it needs no API token, and it
changes nothing:

```sh
suco run read-proxmox-inventory --input '{"address":"pve1","user":"root"}'
```

- For a user that is not root, set `sudo`. Its `sudo` must need no password.
- `"addresses": true` also asks each guest that runs for its IP addresses. A VM needs the QEMU guest
  agent for that.

These work with one VM or container. `guest` is its number or its exact name. They wait until Proxmox
is done:

| Ability                                     | What it does                                                             |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| `start-proxmox-guest`, `stop-proxmox-guest` | Start it, or shut it down. With `force`, turn it off if it does not stop |
| `read-proxmox-snapshots`                    | List its snapshots                                                       |
| `create-proxmox-snapshot`                   | Make one, for example before an upgrade                                  |
| `restore-proxmox-snapshot`                  | Go back to one. What changed since then is lost                          |
| `delete-proxmox-snapshot`                   | Delete one                                                               |

```sh
suco run create-proxmox-snapshot --input \
  '{"address":"pve1","user":"root","guest":"homebridge","snapshot":"before-upgrade"}'
```

## At set times

Suco has no scheduler, because your computer has one. For example, a systemd service and its timer:

```ini
# ~/.config/systemd/user/check-shop.service
[Service]
Type=oneshot
ExecStart=%h/.local/bin/suco run ping-host --input '{"host":"example.com"}'

# ~/.config/systemd/user/check-shop.timer
[Timer]
OnCalendar=*:0/5

[Install]
WantedBy=timers.target
```

`systemctl --user enable --now check-shop.timer` starts it. An ability that fails has the exit code 1,
so systemd shows it as failed. It has no settings of your shell, so set the [secrets](#secrets) for it.

Suco keeps state and results for each project, and outside of a Git repository for each folder. So give
services that work together the same `WorkingDirectory`.

## Linear

`find-linear-issues`, `create-linear-issue` and `ensure-linear-issue` work with the
issues of a [Linear](https://linear.app) team. They need the
[secret](#secrets) `LINEAR_API_KEY`: a personal API key, which you make in Linear under
**Settings > Security & access**.

```sh
suco run ensure-linear-issue --input '{"team":"ENG","title":"Disk is full"}'
```

`LINEAR_API_URL` replaces `https://api.linear.app/graphql`, for example with an
emulator. The key goes to that address.

## Optional collections

Install [Subspace](https://github.com/aiconsultancy/subspace/tree/main/abilities)
with `suco add aiconsultancy/subspace` after reviewing the code. See the
[migration guide](https://github.com/aiconsultancy/suco/blob/main/SUBSPACE.md)
for CLI, MCP, user abilities and package consumers.

## Add an ability

```sh
suco run create-ability --input \
  '{"repository":".","provider":"hosts","name":"read-dns","description":"Look up the DNS records of a host."}'
```

This writes the contract, the behaviour and a test, and prints the next steps.
See [AGENTS.md](AGENTS.md) for the rules and `providers/hosts/src/check-hosts` for a
composite.

## Use abilities in Alchemy

[Alchemy](https://alchemy.run) runs programs in the cloud: agents, schedules, webhooks and
durable workflows. `@aiconsultancy/suco/alchemy` makes an ability a part of one, with the same contract. It
needs `@alchemy.run/ai`, which Suco does not install for you:

```sh
bun add @aiconsultancy/suco @alchemy.run/ai@2.0.0-beta.88
```

`asTool` makes an ability a tool that an Alchemy process can mention:

```ts
import { asTool } from "@aiconsultancy/suco/alchemy";
import { PingHost } from "@aiconsultancy/suco/hosts";
import * as AI from "@alchemy.run/ai";

export class Watcher extends (AI.Process<Watcher>()("Watcher", {
  description: "Say which hosts do not answer.",
})`Check each host with ${asTool(PingHost)}.`) {}
```

`runStep` makes a call one step of a durable workflow. If the program stops, the workflow
goes on later, and a step that ended does not run again:

```ts
Effect.fnUntraced(function* ({ host }) {
  const before = yield* runStep("ping before", PingHost, { host });
  yield* DurableDeferred.await(Approved);
  const after = yield* runStep("ping after", PingHost, { host });
  return [before.reachable, after.reachable];
});
```

- Give each step of a workflow its own name. With the same name, a second step gets the
  result of the first.
- If a declared secret is in a field with a rule, such as a pattern, `<redacted>` can break
  that rule. A step accepts this, but the call of a tool then crashes, after the ability did
  its work. So do not return a secret.
- A step that is cut off runs again from its start. So be careful with an ability that
  writes or destroys, and with a composite: all its abilities run again.
- In a schedule or a webhook, call an ability as in any other code: `yield* PingHost` gives
  a function.

The program must provide the `layer` of each ability, for example `InspectRunsLive.layer` from
`@aiconsultancy/suco/history`, and what it needs. `@aiconsultancy/suco/linear` exports `Linear.layer` for its abilities.
`sqlHistory` keeps the run history and
`sqlState` keeps the state, in the SQL database of your program. In a Cloudflare Worker that
is D1:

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

- They make the tables `suco_runs` and `suco_state` when they are first used. They work with
  each `SqlClient` of Effect for SQLite.
- The history keeps the runs of 30 days, unless you give `keepFor`. It removes older ones while
  a program uses it, so a run can stay up to an hour longer, or until the next use. An ability
  waits for the history, because a Worker cannot work after its answer. If the history fails, the ability still
  works, and there is a warning in the log.
- All programs that use the same database share the state, in each stage too, so give each
  stage its own database. Two calls at the same time do not lose a change, but `modify` can
  run its function again. So do nothing else in that function.
- `withoutHistory` keeps no history. Without `sqlState`, an ability that has state fails with
  `StateUnavailable`.

An ability that starts programs, such as `ping-host`, cannot run in a Cloudflare Worker.
Your `tsconfig.json` must have `allowImportingTsExtensions`, because Suco is TypeScript that
is not compiled.

## Website

`site/` is the source of the website. Two abilities of this project build and check it, so
[trust them](#abilities-of-a-project) first:

```sh
suco trust build-site check-site
suco run build-site              # writes site/dist
suco run check-site
```

`build-site` makes the labels in the page from the contracts, so build again after you
change one.

## Develop

```sh
mise install    # Bun and the other tools
make deps
bun link        # `suco` now runs this checkout
```

`make check` runs the typecheck, lint, format check and tests. `make hooks-install`
installs the Git hooks. `LOG_LEVEL` sets the minimum log level (default `Warn`).
An invalid value stops startup. Logs go to stderr.

`make e2e` uses [tear](https://github.com/anomalyco/tear) to run real servers and
commands in random orders. If it finds a bug, it prints the shortest steps and a
command that repeats them.

## Release

[release-please](https://github.com/googleapis/release-please) keeps a pull request open with
the next version and the changelog. It makes them from the titles of the commits on `main`,
so do not change them by hand. To release that version:

1. Select "Approve workflows to run" on the pull request. GitHub asks for this because a
   program made it, and asks again after each merge to `main`.
2. Merge it when the checks pass. The `Release` workflow then makes the tag and the release
   on GitHub, tests the package, sends it to npm, and adds a binary for each system to the
   release.
3. Look at it in "Staged Packages" on npmjs.com, then approve it with your second factor.
   Nobody can install it before that.

Configure the trusted publisher for `@aiconsultancy/suco` once with a second factor
and npm 11.15 or later. Only `main` can use the GitHub environment `npm`.

```sh
npm trust list @aiconsultancy/suco
npm trust github @aiconsultancy/suco --file release.yml --repo aiconsultancy/suco --env npm --allow-stage-publish
```

npm keeps the publisher email in the public package metadata. Check it with
`npm profile get email` before publishing.

Suco builds itself with its own abilities, which are in `.agents/abilities`. Read them, then
make the same files here. This does not publish them:

```sh
suco trust build-package build-binary
suco run build-package     # the npm package, in dist/npm
suco run build-binary      # the binary for this computer
```

## Licence

[Apache License 2.0](LICENSE)
