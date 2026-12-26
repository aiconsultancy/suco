# Composition: workflows, programs and traces

Status: proposal. Nothing of this is built. A prototype ran the examples below against
`ping-host`, `ensure-linear-issue` and an emulated Linear.

## Goal

An agent can join abilities into something bigger, at run time or for good. The steps then run
the same way each time, with no model between them. The data between them has a Schema, and all
of it is one trace.

## A workflow is an ability

| Way to compose     | Form                                | Use it for                                    |
| ------------------ | ----------------------------------- | --------------------------------------------- |
| TypeScript ability | `contract.ts` and `live.ts`         | All that needs code. This exists.             |
| Declared workflow  | `workflow.yaml` or `workflow.jsonc` | Steps that repeat, and need no code           |
| Ad hoc workflow    | The same data, in one tool call     | The same, before you save it                  |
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
          - is: { reachable: false }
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
        else: {}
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
- **Three kinds of step.** `run` calls an ability. `each` does a block for each item of a list,
  one after the other, or `atOnce: 8` at the same time. `match` takes the first case that fits.
  `else` is required, and `{}` means nothing.
- **Keys with `$` are from Suco. All else is data.** `$from` gives a value of the input or of an
  earlier step. `$text` joins texts, numbers and booleans.
- **A condition compares, and does not calculate.** A pattern has the fields that must be equal.
  For more there are `$in`, `$not`, `$exists`, `$lt`, `$lte`, `$gt` and `$gte`. There are no
  regular expressions.
- **`catch` names an error of the ability.** An error that it does not name ends the workflow.
- **What is not there is left out.** If a reference leads to nothing, the output has no such
  field. `each` leaves out an item without an output.

### No code, on purpose

The file has no expressions, no templates and no scripts, and Suco evaluates nothing in it. A
value from outside is never read as a reference: with the input `{"$from":"input.secret"}`, the
prototype gave back that text, and not the secret. If a workflow needs more, write an ability for
that part, or convert the workflow to TypeScript.

### Checked before it runs

The file has only the description, the input, the steps and the output. Suco works out the rest
of the contract: the Schema of the output, the errors, `uses`, and the strongest effect of all
its abilities. It refuses, with the place in the file:

- a reference to nothing, or to a later step
- an input that is missing, unknown or of the wrong type, and one that can be missing because its
  step can be left out
- an ability or an error that does not exist
- a case that can never fit
- a key that is there two times, or that Suco does not know

Rules such as `pattern` are checked when the step runs, as today. A prototype of this check, for
a smaller form of the file, had the right result in 22 of 22 cases.

## Ad hoc

**As data.** A new tool `workflow` takes the same structure as the file, with its input. Suco
checks it first, and then runs it. An agent can call it from the code mode of its harness, and
`suco workflow -` reads it from stdin. With `save: "report-down-hosts"`, Suco writes it as a file.

**As a program.** `code` stays as it is, with JavaScript for branches and loops, and gets one
helper, `match(value, cases)`, with the patterns of the file. The same job:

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

Neither can call an ability with the effect `destroys`, as `code` cannot today. A saved workflow
that uses one has that effect itself, so the agent asks the user first.

## The same call and result for each ability

Each ability takes one more optional field, `_suco`, which its author does not declare:

| Field     | Meaning                                                              |
| --------- | -------------------------------------------------------------------- |
| `session` | The session of the agent. Suco finds it by itself in most harnesses. |
| `trace`   | A name that joins separate calls in one trace, such as `release-2.4` |

This adds about 420 tokens to the list of the tools, for 14 abilities. Suco takes the first of
these that it finds: `_suco`, then what the harness sends with the call (OpenCode and Codex send
a session, and some clients `traceparent`), then the environment (Claude Code sets a session, and
a shell can have `TRACEPARENT`).

Each run has the same result around the output of the ability:

```ts
type Result<Output, Failure> = {
  readonly ability: string;
  readonly run: string;
  readonly trace: string;
  readonly session: string | null;
} & (
  | { readonly status: "succeeded"; readonly output: Output }
  | { readonly status: "failed"; readonly error: Failure }
);
```

An agent still sees only the output, as today. If the call had `_suco`, the output also has
`_suco: { run, trace }`. The whole result is in `_meta` of MCP, and in `suco run --full`.

What an ability with a side effect returns stays the choice of its author. The advice in the
skill: return the ID, and what the next step needs.

## Traces and logs

- **Standard variables turn it on**, such as `OTEL_EXPORTER_OTLP_ENDPOINT` and
  `OTEL_TRACES_EXPORTER=otlp`. Effect has the exporter. The prototype needed 5 lines and no
  package. A command took 2 to 7 ms longer.
- **One span for each ability**, below the ability or the workflow that called it. The prototype
  had this for a workflow, for `code` and for the MCP server.
- **Calls with the same `trace` are in one trace**, also from other processes. Suco makes the ID
  of the trace from the session and the name. In Jaeger, two runs were in one tree. Jaeger marks
  such a trace as "Incomplete", because no span is the parent of all.
- **Names that other tools know:** `execute_tool ping-host` and `invoke_workflow
  report-down-hosts`, with `gen_ai.tool.name`, `session.id`, `error.type`, and `suco.step` for the
  step. The `gen_ai` names can still change, so they are in one file.
- **No inputs and outputs**, no texts of errors and no paths, if the user does not turn them on.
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

## Convert to TypeScript

`suco eject <name>` writes `contract.ts` and `live.ts` from a workflow, in the form of
[`check-deploy`](../../examples/.agents/abilities/check-deploy). It goes one way only.

## Benchmark

Four ways to do the same jobs of 4 to 8 steps, with the same operations behind them: several
skills with scripts, the abilities as single tools, an ad hoc workflow, and a declared workflow.
The jobs have side effects, a branch, and an error that we plant.

In this order: the right end state, each side effect exactly once, the same end state in 8 of 8
runs, recovery after the error, model turns, tokens and time. One variation changes the job a
little, so that the declared workflow does not fit any more. To see 20% fewer tokens for sure
takes about 32 runs for each way.

## Steps

Each is a pull request of its own, and useful without the next one.

1. `_suco`, the session, the result, traces and logs
2. Workflow files: the check, the run, the derived contract
3. The tool `workflow`, with `save`, and `match` in `code`
4. The benchmark
5. `suco eject`
6. Resume after a crash

## Left out

- **Parallel branches.** `each` has `atOnce`. More can come when a real workflow needs it.
- **Retries and timeouts in the file.** They need `repeatable` first, so they come with step 6.
- **Jumps to another step, and `while`.** Without them, each workflow ends.
- **Undo.** An ability that takes something back is one more ability.
