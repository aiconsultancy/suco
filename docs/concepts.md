# Concepts

An **ability** is a capability with a name, such as `read-prometheus-status`. Its **contract** says what it
takes, what it returns and how it can fail. Suco checks each input and each output against the
contract, so the caller of an ability gets the declared output or a declared error.

The [alert workflow](architecture.md) takes a namespace from a Prometheus
alert and passes it to `check-namespace`. That workflow works just as well
on its own when you want to investigate a cluster without sending a message.

## Words

| Word      | Meaning                                                                            |
| --------- | ---------------------------------------------------------------------------------- |
| Ability   | A capability with a name, a contract and a behaviour                               |
| Contract  | The description, input, output, errors and effect of an ability, in `contract.ts`  |
| Behaviour | The code that does the work, in `run.ts`                                           |
| Effect    | What an ability does to the world: `reads`, `writes` or `destroys`                 |
| Composite | An ability that calls other abilities. It lists them in `uses`                     |
| Workflow  | An ability made of steps in a YAML or JSONC file, without code                     |
| Program   | A short JavaScript text that calls abilities one time, with the tool `code`        |
| Provider  | The abilities of one area in Suco, such as `suco/hosts`, and the client they share |
| Catalogue | The [list](catalogue.md) of all built-in and first-party abilities                 |
| Run       | One call of an ability. Suco links it to the run that called it                    |
| Daemon    | The background process that manages services and dispatches runs                   |
| Service   | A running component that owns resources and can emit events                        |
| Event     | A typed occurrence from one service instance                                       |
| Trigger   | A rule that matches an event and maps its fields to one ability or workflow        |
| Namespace | The owner of an ability that you added, such as `laranja` in `laranja/say-hello`   |

Suco is written with [Effect](https://effect.website). The effect of an ability is a label for
safety, and is not the `Effect` type of that library.

## The three effects

| Effect     | Meaning                                                | Example        |
| ---------- | ------------------------------------------------------ | -------------- |
| `reads`    | It changes nothing that you would notice               | `ping-host`    |
| `writes`   | It adds or changes something, and removes nothing      | `write-file`   |
| `destroys` | It can delete or replace something, or run any command | `replace-file` |

A composite has the strongest effect of itself and the abilities that it uses. An ability that remembers
something has at least the effect `writes`.

Suco does not ask you before an ability writes or destroys. The effect becomes a hint on the MCP tool, and your
agent decides if it asks you. There is one limit: a [program](code.md) cannot call an ability that destroys.

## Where abilities come from

| Place                            | Who can use them    | Does Suco ask first?                      |
| -------------------------------- | ------------------- | ----------------------------------------- |
| Suco itself                      | You                 | No                                        |
| `~/.agents/abilities`            | You, in all folders | No. [You wrote or added them](add.md)     |
| `.agents/abilities` of a project | All who work on it  | Yes. [You trust each one first](trust.md) |

An ability from one place cannot replace an ability from a place above it. If both have the same name, only the
other abilities [of the same project](trust.md#names) use the one below.

## Skills and abilities

A skill is a text that tells an agent how to do something. The agent reads the text, and does the
steps itself each time. An ability is a program that does the steps, with a checked result.

Use a skill for judgement, such as how to review a change. Use an ability for steps that must run
the same way each time. A skill can tell the agent which abilities to call.
