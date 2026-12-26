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

| Part          | What it is                                                                                           |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `description` | What the workflow does. An agent chooses it by this text                                             |
| `input`       | The type of each input, as in JSON Schema. A caller can leave out only an input that has a `default` |
| `steps`       | What to do, in this order. Each step has an `id`, which names its result                             |
| `output`      | The fields that the workflow returns. A field whose value is missing is left out                     |

There are three kinds of step:

| Step    | Its keys                | What it does                                                                                    |
| ------- | ----------------------- | ----------------------------------------------------------------------------------------------- |
| `run`   | `with`, `catch`         | Calls an ability                                                                                |
| `each`  | `as`, `atOnce`, `steps` | Does its steps for each item of a list, one after the other, or up to `atOnce` at the same time |
| `match` | `cases`, `else`         | Takes the first case that fits. `else` is required. It has steps and an output, or it is `skip` |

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

## Errors

An error ends the workflow, and the caller gets it. To go on instead, name the error in the `catch` of
the step. The steps and the output there can read the fields of the error, as in
`$from: error.reason`.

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
