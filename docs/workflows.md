# Workflows

A workflow is an ability that joins other abilities, and needs no code. Put its steps in a
`workflow.yaml` or a `workflow.jsonc`, in the folder of the ability:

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

Run it as you run each other ability:

```sh
suco run find-down-hosts --input '{"hosts":["127.0.0.1"]}'
```

## The parts of the file

| Part          | What it is                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------ |
| `description` | What the workflow does. An agent chooses it by this text                                   |
| `input`       | The type of each input, as in JSON Schema. An input is optional only if it has a `default` |
| `steps`       | What to do, in this order. Each step has an `id`, which names its result                   |
| `output`      | The fields that the workflow returns. A field whose value is missing is left out           |
| `keepResults` | How many of its last results Suco [keeps](state.md#kept-results). Without this line: none  |

There are three kinds of step:

| Step    | Its keys                          | What it does                                                                                                                        |
| ------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `run`   | `with`, `catch`, `until`          | Calls an ability                                                                                                                    |
| `each`  | `as`, `atOnce`, `steps`, `output` | Does its steps for each item of a list, one after the other. With `atOnce`, from 1 to 100, it does up to that many at the same time |
| `match` | `cases`, `else`                   | Takes the first case that fits. `else` is required: it has `steps`, an `output` or both, or it is `skip`                            |

And two ways to use a value:

- `{ $from: ping.reachable }` is a value of the input or of an earlier step.
- `{ $text: ["Host ", { $from: host }, " is down"] }` joins texts, numbers and booleans.

If your data has a key that starts with `$`, write two of them, as in `$$from`.

## Conditions

`matches` has the fields that must be equal. It ignores all other fields. For more than equality, use
`$in`, `$not`, `$exists`, `$lt`, `$lte`, `$gt` or `$gte`:

```yaml
cases:
  - matches: { state: { $in: [open, new] }, age: { $gt: 30 } }
```

In a case, all that `matches` asks for is there. So after `matches: { certificate: { daysLeft: { $lt: 14 } } }`,
its steps and its `output` can use `certificate.daysLeft`, also if a website can have no certificate.

## Wait for an answer

Use `until` to repeat a step until its answer matches a condition. It uses the same `matches`
as `match`. Only an ability with the effect `reads` can repeat. This step waits for a host to
answer a ping:

```yaml
steps:
  - id: ping
    run: ping-host
    with: { host: { $from: input.host } }
    until: { matches: { reachable: true }, seconds: 300, every: 10 }
```

Suco calls the ability at once, then waits `every` seconds between calls. Each call is a run in
the [history](history.md). `every` is from 1 to 600, not more than `seconds`, and defaults to 5. `seconds` is required and
is from 1 to 3600. It limits the whole step, even if a call does not finish. At that limit,
Suco stops polling and returns `StepRefused`. It shows up to 2000 characters of what the ability
said last, with secrets hidden. That can also be an error that a `catch` handles. If the ability
gave no answer, it says so. The next step does not run. An agent can have a shorter limit for one call, and then it stops the workflow.

An error ends the workflow unless a `catch` handles it. With `until`, a `catch` can only have
an `output`. Suco checks that output against `matches` too.

## Errors

An error ends the workflow, and the caller gets it. To handle the error instead, name it in the `catch` of the
step. Inside `catch`, `steps` and `output` can read the fields of the error, such as
`{ $from: error.reason }`.

## Which abilities it can call

A workflow can call the abilities of Suco, and those in the folders beside it, also other workflows. Suco
works out the rest of the contract from them: the type of the output, the errors, the secrets and the
effect.

## Checked before it runs

Suco checks the whole file before it runs a step. A wrong name, a wrong type, or a value that can be
missing is a problem, and Suco says where it is, such as
`steps[0].with.host: a number is not a text`.

Some things are only known later, such as the content of a config file. Suco checks these when the step
runs. If the value does not fit, the workflow ends with the error `StepRefused`.

## No code, on purpose

A workflow has no expressions and no scripts, and Suco never reads a value from outside as a part of the
workflow. If you need to calculate something, [write an ability](write.md) for it, and call that one.

[The design of composition](design/composition.md) has the full rules, and the reasons for them.
