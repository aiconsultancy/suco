# Composition: workflows, programs and traces

This page explains why workflows, programs and traces work as they do. To use them, read
[Workflows](../workflows.md), [Combine abilities in code](../code.md) and [Traces and logs](../traces.md).

**What is built:** steps 1 to 4 of the [steps](#steps) at the end. Three parts are agreed, but not built yet:
the [conversion to TypeScript](#convert-to-typescript), [durability](#ready-for-durability), and the Schema of
a run that ended.

## Goal

An agent can join abilities into something bigger, at run time or for good. The steps then run
the same way each time, with no model between them. The data between them has a Schema, and all
of it is one trace.

## A workflow is an ability

| Way to compose     | Form                                | Use it for                                    |
| ------------------ | ----------------------------------- | --------------------------------------------- |
| TypeScript ability | `contract.ts` and `run.ts`          | All that needs code. This exists.             |
| Declared workflow  | `workflow.yaml` or `workflow.jsonc` | Steps that repeat, and need no code           |
| Ad hoc program     | JavaScript in the tool `code`       | A job for once, or one that needs calculation |

A declared workflow is in `.agents/abilities/<name>`, in place of the two TypeScript files. It
has a name, a contract, a trust step and a history as each other ability has. So a workflow can
call a workflow, and that needs no new rule.

## The file

```yaml
description: Which hosts are down? Makes sure that each of them has a Linear issue.
input:
  team: { type: string }
  hosts: { type: array, items: { type: string } }
steps:
  - id: checks
    each: { $from: input.hosts }
    as: host
    steps:
      - id: ping
        run: ping-host
        with: { host: { $from: host } }
      - id: report
        match: { $from: ping }
        cases:
          - matches: { reachable: false }
            steps:
              - id: ensure
                run: ensure-linear-issue
                with:
                  team: { $from: input.team }
                  title:
                    { $text: ["Host ", { $from: host }, " does not answer"] }
                catch:
                  LinearAccessDenied: { output: { denied: true } }
            output:
              host: { $from: host }
              issue: { $from: ensure.issue.identifier }
              denied: { $from: ensure.denied }
        else: skip
    output: { $from: report }
output:
  down: { $from: checks }
```

For one host that answers, one that does not, and one that Linear refuses, it gives:

```json
{
  "down": [
    { "host": "shop.invalid", "issue": "ENG-1" },
    { "host": "secret.invalid", "denied": true }
  ]
}
```

### Rules

- **One shape, the block.** A block has `steps`, and then an `output`. The file, the body of
  `each`, each case of `match` and each `catch` are blocks.
- **Four kinds of step.** `run` calls an ability. `each` does a block for each item of a list,
  one after the other, or `atOnce: 8` at the same time. `match` takes the first case that fits.
  `else` is required. It is a block, or `skip`. `fail` ends the workflow with a reason.
- **Keys with `$` are from Suco. All else is data.** `$from` gives a value of the input or of an
  earlier step. `$text` joins texts, numbers and booleans, and `$lines` joins the items of a
  list with line breaks. For data with such a key, write it with
  two: `$$schema`.
- **`last` is the last result with the same input**, if the file has `keepResults`. Without the same input, two
  callers that watch other things would each see the result of the other. So there is no `last.input`. Suco knows the
  names of the fields in `last.output`, but not their types, because an older version of the file can have kept it.
- **An input has a type of JSON Schema.** A caller can leave out only one that has a `default`, so
  each input has a value in the steps.
- **A condition compares, and does not calculate.** `matches` has the fields that must be equal, and
  says nothing about the others. A value in it can be a `$from` or a `$text` too.
  For more there are `$in`, `$not`, `$exists`, `$lt`, `$lte`, `$gt` and `$gte`. There are no
  regular expressions. What a `$from` gives to `$in` is a list of values, and never of conditions.
- **`catch` names an error of the ability**, and its block can read the fields of it, as in
  `$from: error.reason`. So no step can have the ID `error` or `input`.
- **An error without a `catch` ends the workflow.** `each` then starts no new item. It
  stops the abilities that only read, and lets those that write come to their end. `fail` does the same, with the
  error `WorkflowFailed`.
- **What can be missing is allowed only where it can be left out:** in an `output`, and in an input
  that is not required. There, the field is then not there. In a `$text`, an `each` or a required
  input, Suco refuses the file. `each` leaves out an item without an output.

### No code, on purpose

The file has no expressions, no templates and no scripts, and Suco evaluates nothing in it. A
value from outside is never read as a reference: with the input `{"$from":"input.secret"}`, the
prototype gave back that text, and not the secret. If a workflow needs more, write an ability for
that part, or convert the workflow to TypeScript.

### Checked before it runs

The file has only the description, the input, the steps, the output, and how many results to
[keep](../state.md#kept-results). Suco works out the rest of the contract: the Schema of the output,
the errors, `uses`, the secrets, and the strongest effect of all its abilities. It refuses, with the
place in the file:

- a reference to nothing, or to a later step
- an input that is missing, unknown or of the wrong type, and one that can be missing because its
  step can be left out
- an ability or an error that does not exist, and two different errors with one name that nobody
  caught
- a case that can never fit
- a key that Suco does not know, and in YAML one that is there two times
- a workflow that calls itself, also through another one. So each workflow ends

Rules such as `pattern` are checked in the file for a value that is written there, and else when the
step runs. The same is true for a value that can be anything, such as the content of a config file. If
it does not fit then, the workflow ends with the error `StepRefused`, which has the place of the
step. A prototype of this check, for
a smaller form of the file, had the right result in 22 of 22 cases.

## Ad hoc

An agent joins abilities for once in a program: in `code`, or in the code mode of its harness.
JavaScript has `if`, `switch` and loops, and agents know them. The same job:

```js
const down = [];
for (const host of hosts) {
  const { reachable } = await tools["ping-host"]({ host });
  if (reachable) continue;
  try {
    const title = `Host ${host} does not answer`;
    const { issue } = await tools["ensure-linear-issue"]({
      team: "ENG",
      title,
    });
    down.push({ host, issue: issue.identifier });
  } catch (error) {
    if (error._tag !== "LinearAccessDenied") throw error;
    down.push({ host, denied: true });
  }
}
return { down };
```

`code` cannot call an ability with the effect `destroys`. A saved workflow that uses one has that
effect itself, so the agent asks the user first.

**There is no tool for a workflow without a file.** It was built and measured, and then left out: in
the [benchmark](#benchmark), no agent used it on its own in 8 runs, and the same steps in one program took
fewer tokens. Its description is 400 tokens in each session.

## The same call and result for each ability

Each ability takes one more optional field, `_suco`, which its author does not declare:

| Field     | Meaning                                                              |
| --------- | -------------------------------------------------------------------- |
| `session` | The session of the agent. Suco finds it by itself in most harnesses. |
| `trace`   | A name that joins separate calls in one trace, such as `release-2.4` |

Suco takes this field out before it checks the input, so the ability never sees it. It adds about
420 tokens to the list of the tools, for 14 abilities. Suco takes the first of
these that it finds: `_suco`, then what the harness sends with the call (OpenCode and Codex send
a session, and some clients `traceparent`), then the environment (Claude Code sets a session, and
a shell can have `TRACEPARENT`).

**In Effect, there is no wrapper.** To call an ability gives `Effect<Output, Failure>`, as today: the
output is the success, each error is typed, and `Effect.catchTag` takes one. The session and the
trace are a `Context.Reference` with a safe default, as the present run is now. Suco sets it once,
where a call comes in, so no ability has to pass it on.

**Outside of Effect, a run that ended is one Schema**, made from the contract. This is not built yet,
because nothing needs it:

```ts
const EndedRun = ({ contract }) =>
  Schema.Struct({
    ability: AbilityName,
    run: RunId,
    session: Schema.OptionFromNullOr(Schema.String),
    trace: Schema.OptionFromNullOr(Schema.String),
    exit: Schema.Exit(contract.output, contract.error, Defect),
  });
```

`Exit` is what Effect has for the end of a run, with success, error, bug and interrupt. `_meta`
of MCP, a flag of `suco run` and later the stored steps can use this one Schema. The history keeps only how
a run ended, as today, and not its output. In a probe, a run
went to JSON and back, and its error was a `FileExists` again, which `catchTag` takes. For a bug, it
has no text, because that can hold anything, also a secret.

An agent still sees only the output, as today, so it stays as its Schema says, and can go into the
next ability as it is. The agent
needs no ID from it to join calls, because it chooses the name in `trace` itself.

What an ability with a side effect returns stays the choice of its author. The advice in the
skill: return the ID, and what the next step needs.

## Traces and logs

- **Standard variables turn it on**, such as `OTEL_EXPORTER_OTLP_ENDPOINT` and
  `OTEL_TRACES_EXPORTER=otlp`. Effect has the exporter. The prototype needed 5 lines and no
  package. A command took 2 to 7 ms longer.
- **One span for each ability**, below the ability or the workflow that called it. The prototype
  had this for a workflow, for `code` and for the MCP server.
- **Calls with the same `trace` are in one trace**, also from other processes. Suco makes the ID
  of the trace from the session and the name. Without a session, it takes the project and the day, so
  that `release` of today is not that of last week. In Jaeger, two runs were in one tree. Jaeger marks
  such a trace as "Incomplete", because no span is the parent of all.
- **Names that other tools know:** `execute_tool ping-host`, also for a workflow, with
  `gen_ai.tool.name`, `session.id`, `error.type`, and `suco.step` for the step. The `gen_ai` names can
  still change.
- **No inputs and outputs**, no texts of errors and no paths, if the user does not turn them on.
  Suco hides declared secrets in them also then.
- **A slow collector does not hold up a command** for more than half a second.
- **Each viewer that knows OpenTelemetry works.** The prototype showed its traces in Jaeger and in
  the dashboard of Aspire 17, which also took the logs. The documentation gets one command to start
  that dashboard. Suco itself does not depend on Aspire, and has no AppHost: an agent starts Suco,
  so there is nothing to start and join, and the command line of Aspire is more than 200 MB.
- `LOG_LEVEL` stays, and the same exporter can take the logs. The history gets the session and
  the trace, so `inspect-runs` can show all runs of a session.

## Ready for durability

Not in the first version. These parts are, because they are hard to add later:

- **Each step has an ID**, and its place gives a path, such as `checks[1]/report/ensure`. Two
  steps of a block cannot have the same ID. In a test with `effect/workflow`, a second step of
  the same name got the result of the first.
- **All calls go through one function.** Later, that function stores the result of each step, and
  gives it back after a crash. In a test, a workflow was killed after step 2, and a new process
  ran only step 3.
- **The contract says if a call can run twice:** `repeatable`. It is true for `reads`, and false
  for the others if the author says nothing. The handler gets a key that is the same in each
  attempt, for APIs that know such keys.
- **If Suco does not know whether a step that is not `repeatable` happened, it stops and asks.**

A run belongs to the file as it was. If the file changed, Suco does not resume it.

## How it is written

Suco builds nothing that Effect has:

| Part                 | Effect                                                                  |
| -------------------- | ----------------------------------------------------------------------- |
| The file             | One `Schema`, which also gives the JSON Schema for editors              |
| A workflow           | `Ability(...).implement(...)`, as each other ability                    |
| `run` and `catch`    | The ability itself, and `Effect.catchTag`                               |
| `each` and `atOnce`  | `Effect.forEach` with `concurrency`. What writes is `uninterruptible`   |
| Session and trace    | `Context.Reference`, `Effect.annotateSpans` and `Effect.withParentSpan` |
| Spans and logs       | `Effect.withSpan`, `Effect.log` and `Otlp.layerFromConfig` in one place |
| The end of a run     | `Exit` and `Schema.Exit`                                                |
| Durable steps, later | `Activity` of `effect/workflow`, which stores the same `Exit`           |

## Convert to TypeScript

This is not built yet. A new command, `eject`, will write `contract.ts` and `run.ts` from a workflow, in the form of
[`check-deploy`](../../examples/.agents/abilities/check-deploy). It goes one way only.

## Benchmark

One job, with the same operations behind each way: check six services, open the tickets that are
missing, go on if one is denied, and write a report. The end state had to be exactly right. All
runs were with OpenCode, on 26 December 2026.

| Way                                       | Astra medium: right, tokens, time | Haiku: right, tokens, time |
| ----------------------------------------- | --------------------------------- | -------------------------- |
| Three skills with scripts                 | 8 of 8, 50,500, 28 s              | 4 of 8, 72,200, 11 s       |
| Four abilities                            | 8 of 8, 51,100, 20 s              | 8 of 8, 68,500, 9 s        |
| Four abilities, told to write one program | 4 of 4, 38,600, 20 s              | 4 of 4, 60,800, 14 s       |
| The tool `workflow`, told to use it       | 4 of 4, 44,900, 24 s              | 4 of 4, 83,300, 40 s       |
| **A saved workflow**                      | 12 of 12, **24,100**, 10 s        | 12 of 12, **32,600**, 5 s  |

The numbers are medians. A saved workflow takes less than half the tokens of the skills or of the
single abilities. This is one job, and Claude Code is not tested.

## Steps

Each is a pull request of its own, and useful without the next one.

1. `_suco`, the session, the result, traces and logs
2. Workflow files: the check, the run, the derived contract
3. The tool `workflow`: built, measured and left out
4. The benchmark
5. The conversion to TypeScript
6. Resume after a crash

## Left out

- **Parallel branches.** `each` has `atOnce`. More can come when a real workflow needs it.
- **Retries and timeouts for steps that write.** They need `repeatable` first, so they come with
  step 6. A step with `reads` can already use [`until`](../workflows.md#wait-for-an-answer).
  Repeating it is safe because it does not write.
- **Jumps to another step, and `while`.** Without them, each workflow ends.
- **Undo.** An ability that takes something back is one more ability.
