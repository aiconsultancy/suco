import { expect, test } from "bun:test";
import { Effect, Layer, Schema } from "effect";
import {
  Ability,
  type AbilityImplementation,
  type AbilityKey,
  type RunLog as Log,
} from "suco";
import { Catalogue } from "suco/catalogue";
import { RunLog } from "suco/runs";
import { memoryStatesLayer } from "suco/state";
import { readWorkflow, workflowAbility } from "../src/index.ts";

/** A list that can have only such lists in it. */
type Tree = ReadonlyArray<Tree>;
const Tree: Schema.Codec<Tree> = Schema.Array(Schema.suspend(() => Tree));
class Look extends Ability("look", {
  description: "Look at a website.",
  effect: "reads",
  input: { site: Schema.String },
  output: {
    status: Schema.NullOr(Schema.Number),
    problem: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
    page: Schema.NullOr(Schema.Struct({ title: Schema.NullOr(Schema.String) })),
    tree: Tree,
  },
}) {}
const LookImplementation = Look.implement(
  Effect.succeed(({ site }) =>
    Effect.succeed(
      site.startsWith("down")
        ? { status: null, problem: "no route", page: null, tree: [] }
        : { status: 200, page: { title: site }, tree: [[], [[]]] },
    ),
  ),
);
class Give extends Ability("give", {
  description: "Give what it gets.",
  effect: "reads",
  input: { json: Schema.Json },
  output: { json: Schema.Json },
}) {}
const GiveImplementation = Give.implement(
  Effect.succeed(({ json }) => Effect.succeed({ json })),
);

type Implementation = AbilityImplementation<never, AbilityKey<string> | Log>;
const OWN: ReadonlyArray<Implementation> = [
  LookImplementation,
  GiveImplementation,
];
const made = (
  text: string,
  name = "flow",
  others: ReadonlyArray<Implementation> = [],
) =>
  readWorkflow(text, "yaml").pipe(
    Effect.flatMap((file) => workflowAbility(name, file, [...OWN, ...others])),
  );
const callOf =
  (...flows: ReadonlyArray<Implementation>) =>
  (name: string, input: unknown = {}) =>
    Catalogue.use(({ get }) => get(name)).pipe(
      Effect.flatMap(({ invoke }) => invoke(input)),
      Effect.catchTag("AbilityFailed", ({ error }) => Effect.succeed(error)),
      Effect.provide(
        Catalogue.layer<AbilityKey<string> | Log>([...OWN, ...flows]).pipe(
          Layer.provide(RunLog.layerNoop),
        ),
      ),
    );

const GUARD = `
description: Test.
keepResults: 5
input: { site: { type: string } }
steps:
  - { id: site, run: look, with: { site: { $from: input.site } } }
  - id: status
    match: { $from: site.status }
    cases: [{ matches: { $not: null }, output: { $from: site.status } }]
    else: { steps: [{ id: down, fail: { $text: [{ $from: input.site }, " is down"] } }] }
output: { is: { $text: ["The status is ", { $from: status }] } }
`;
const errorsOf = ({ contract }: Implementation) =>
  [...new Set(contract.errors.map(({ identifier }) => identifier))].toSorted();

test("fail ends the workflow with a reason, and a caller can catch it", () =>
  Effect.gen(function* () {
    const flow = yield* made(GUARD);
    const calling = (more: string) => `
description: Test.
steps:
  - id: all
    each: [up.a, down.b]
    as: site
    steps: [{ id: one, run: flow, with: { site: { $from: site } }${more} }]
    output: { $from: one }
output: { all: { $from: all } }`;
    const catching = yield* made(
      calling(
        ", catch: { WorkflowFailed: { output: { $from: error.reason } } }",
      ),
      "catching",
      [flow],
    );
    const passing = yield* made(calling(""), "passing", [flow]);
    const instead = yield* made(
      calling(
        ', catch: { WorkflowFailed: { steps: [{ id: own, fail: { $text: ["Stop: ", { $from: error.reason }] } }] } }',
      ),
      "instead",
      [flow],
    );
    const call = callOf(flow, catching, passing, instead);
    expect(yield* call("flow", { site: "up.a" })).toEqual({
      is: "The status is 200",
    });
    const failed = { _tag: "WorkflowFailed", step: "status/down" };
    expect(yield* call("flow", { site: "down.b" })).toEqual({
      ...failed,
      reason: "down.b is down",
    });
    expect(yield* call("catching")).toEqual({
      all: [{ is: "The status is 200" }, "down.b is down"],
    });
    expect(yield* call("passing")).toEqual({
      ...failed,
      reason: "down.b is down",
    });
    expect(yield* call("instead")).toEqual({
      ...failed,
      step: "all[1]/one/own",
      reason: "Stop: down.b is down",
    });
    expect([flow, catching, passing, instead].map(errorsOf)).toEqual([
      ["StepRefused", "WorkflowFailed"],
      ["StepRefused"],
      ["StepRefused", "WorkflowFailed"],
      ["StepRefused", "WorkflowFailed"],
    ]);
    // It is no result.
    const { results } = yield* Catalogue.use(({ get }) => get("flow")).pipe(
      Effect.provide(
        Catalogue.layer<AbilityKey<string> | Log>([...OWN, flow]).pipe(
          Layer.provide(RunLog.layerNoop),
        ),
      ),
    );
    expect(yield* results.stored).toHaveLength(4);
  }).pipe(Effect.provide(memoryStatesLayer), Effect.runPromise));

test("a workflow and its branches can end in fail without output", () =>
  Effect.gen(function* () {
    const flow = yield* made(`description: Test.
steps:
  - id: decide
    match: true
    cases: [{ matches: true, steps: [{ id: stop, fail: stopped }] }]
    else: { steps: [{ id: other, fail: other }] }`);
    expect(yield* callOf(flow)("flow")).toMatchObject({
      _tag: "WorkflowFailed",
      step: "decide/stop",
      reason: "stopped",
    });
  }).pipe(Effect.runPromise));

const fileOf = (steps: string, output = "{ a: 1 }") =>
  `description: Test.
input: { all: { type: array, items: { type: string }, default: [] }, deep: { type: array, items: { type: array, items: { type: object } }, default: [] } }
steps: ${steps}
output: ${output}`;
const LOOK = "{ id: a, run: look, with: { site: up } }";
const TITLE = "{ $text: [{ $from: a.page.title }] }";
const inCase = (of: string, matches: string, text: string) =>
  fileOf(
    `[${LOOK}, { id: b, run: give, with: { json: 1 } }, { id: m, match: { $from: ${of} }, cases: [{ matches: ${matches}, output: ${text} }], else: skip }]`,
  );
const NULL = "null cannot be a part of a text";
const failEach = (list: string) =>
  `[{ id: all, each: ${list}, as: item, steps: [{ id: stop, fail: stopped }] }]`;

test.each([
  [`description: Test.\nsteps: [${LOOK}]`, "output: "],
  ...["$lt", "$lte", "$gt", "$gte"].map(
    (op) =>
      [
        inCase(
          "a.status",
          `{ ${op}: { $from: a.status } }`,
          "{ $text: [{ $from: a.status }] }",
        ),
        "",
      ] as const,
  ),
  [fileOf(`[${LOOK}]`, "{ a: { $text: [{ $from: a.status }] } }"), NULL],
  [fileOf(`[${LOOK}]`, "{ a: { $text: [null] } }"), NULL],
  // A case takes null away, if null does not fit its condition.
  ...[
    "{ $not: null }",
    "200",
    "{ $gt: 5 }",
    "{ $in: [200, 201] }",
    "{ $exists: true, $not: null, $in: [200, { $from: a.status }] }",
  ].map(
    (matches) =>
      [
        inCase("a.status", matches, "{ $text: [{ $from: a.status }] }"),
        "",
      ] as const,
  ),
  ...[
    "{ $exists: true }",
    "{ $not: 200 }",
    "{ $in: [200, null] }",
    "null",
    // This can be null when the workflow runs.
    "{ $from: b.json }",
    "{ $in: [{ $from: b.json }] }",
  ].map(
    (matches) =>
      [
        inCase("a.status", matches, "{ $text: [{ $from: a.status }] }"),
        NULL,
      ] as const,
  ),
  [
    inCase("a", "{ page: { title: { $not: null } } }", TITLE),
    "it can be missing",
  ],
  [inCase("a", "{ page: { title: { $gt: a } } }", TITLE), ""],
  [
    inCase(
      "a",
      "{ problem: { $not: null } }",
      "{ $text: [{ $from: a.problem }] }",
    ),
    "it can be missing",
  ],
  [
    inCase(
      "a",
      "{ problem: { $exists: true, $not: null } }",
      "{ $text: [{ $from: a.problem }] }",
    ),
    "",
  ],
  [fileOf(`[${LOOK}]`, "{ a: { $lines: { $from: input.all } } }"), ""],
  [fileOf(`[${LOOK}]`, "{ a: { $lines: { $from: a.tree } } }"), ""],
  [
    fileOf(
      `[${LOOK}]`,
      "{ a: { $lines: [a, 1, true, [b, { $from: input.all }]], $maxLength: 9 } }",
    ),
    "",
  ],
  [
    fileOf(`[${LOOK}]`, "{ a: { $lines: { $from: b.json } } }").replace(
      LOOK,
      "{ id: b, run: give, with: { json: 1 } }",
    ),
    "",
  ],
  [
    fileOf(`[${LOOK}]`, "{ a: { $lines: a } }"),
    'output.a.$lines: "a" is not a list',
  ],
  [
    fileOf(`[${LOOK}]`, "{ a: { $lines: { $from: a.page } } }"),
    "output.a.$lines: an object is not a list",
  ],
  [
    fileOf(`[${LOOK}]`, "{ a: { $lines: { $from: input.deep } } }"),
    "output.a.$lines: an object cannot be a part of a text",
  ],
  [
    fileOf(`[${LOOK}]`, "{ a: { $lines: [a, { $from: a.status }] } }"),
    `output.a.$lines: ${NULL}`,
  ],
  [
    fileOf(`[${LOOK}]`, "{ a: { $lines: [{ $from: a.problem }] } }").replace(
      "NullOr",
      "",
    ),
    "output.a.$lines",
  ],
  [
    fileOf(`[${LOOK}]`, "{ a: { $lines: [a], $maxLength: 0 } }"),
    "$maxLength needs a positive integer",
  ],
  [
    fileOf(
      `[${LOOK}]`,
      "{ a: { $lines: [a], $maxLength: { $from: a.status } } }",
    ),
    "$maxLength needs a positive integer",
  ],
  [
    fileOf(`[${LOOK}]`, "{ a: { $lines: [a], text: b } }"),
    "$lines must be alone",
  ],
  [
    fileOf(`[${LOOK}]`, "{ a: { $maxLength: 5 } }"),
    "Suco does not know $maxLength here",
  ],
  [
    fileOf(`[${LOOK}]`, "{ a: { $lines: [a], $maxLength: 1.5 } }"),
    "$maxLength needs a positive integer",
  ],
  [
    `description: Test.\nsteps: [{ id: stop, fail: done }, ${LOOK}]`,
    "steps[1]: a step before this always ends the workflow",
  ],
  [
    fileOf(
      `[{ id: all, each: [1], as: item, steps: [{ id: stop, fail: done }, ${LOOK}] }]`,
    ),
    "steps[0].steps[1]: a step before this always ends the workflow",
  ],
  [fileOf("[{ id: a, fail: 5 }]"), "steps[0].fail: 5 is not a text"],
  [
    fileOf(`[${LOOK}, { id: b, fail: { $from: a.problem } }]`),
    "steps[1].fail: it can be missing",
  ],
  // No output comes after this.
  [`description: Test.\nsteps: ${failEach("[1]")}`, ""],
  [
    fileOf(failEach("[1]")),
    "output: a step before this always ends the workflow",
  ],
  [fileOf(failEach("[]")), ""],
  [fileOf(failEach("{ $from: input.all }")), ""],
  [
    fileOf("[{ id: a, fail: stop }]"),
    "output: a step before this always ends the workflow",
  ],
  [
    fileOf(
      `[${LOOK}, { id: m, match: { $from: a.status }, cases: [{ matches: 200, steps: [{ id: x, fail: a }] }], else: { steps: [{ id: x, fail: b }] } }]`,
    ),
    "output: a step before this always ends the workflow",
  ],
  // With only one of them, there can be nothing.
  [
    fileOf(
      `[${LOOK}, { id: m, match: { $from: a.status }, cases: [{ matches: 200, steps: [{ id: x, fail: a }] }], else: skip }]`,
      "{ a: { $text: [{ $from: m }] } }",
    ),
    '"m" never has a value',
  ],
])("Suco checks the texts in %s", (text, problem) =>
  Effect.gen(function* () {
    const problems = yield* made(text).pipe(
      Effect.as<ReadonlyArray<string>>([]),
      Effect.catchTag("WorkflowInvalid", (error) =>
        Effect.succeed(error.problems),
      ),
    );
    expect(problems.join("\n")).toContain(problem);
    expect(problems.length > 0).toBe(problem !== "");
  }).pipe(Effect.runPromise),
);

const outputOf = (output: string, json: unknown) =>
  made(
    `description: Test.\ninput: { json: { type: array, items: { type: string }, default: [] } }\nsteps: [{ id: any, run: give, with: { json: ${JSON.stringify(json)} } }]\noutput: { a: ${output}, b: 1 }`,
  ).pipe(Effect.flatMap((flow) => callOf(flow)("flow")));

test.each([
  [
    "{ $lines: { $from: any.json } }",
    ["a", 1, [true, ["b"]], []],
    "a\n1\ntrue\nb",
  ],
  ["{ $lines: [top, { $from: any.json }] }", ["a", "b"], "top\na\nb"],
  ["{ $lines: { $from: any.json } }", [], ""],
  // Nobody knew before that there is something else in it.
  ["{ $lines: { $from: any.json } }", ["a", null], undefined],
  ["{ $lines: { $from: any.json } }", ["a", { b: 1 }], undefined],
  ["{ $lines: { $from: any.json } }", "a", undefined],
  ["{ $text: [{ $from: any.json }] }", null, undefined],
  ["{ $text: [{ $from: any.json }] }", 0, "0"],
  // It fits exactly, and then one is too many.
  [
    "{ $lines: { $from: any.json }, $maxLength: 14 }",
    ["abcd", "efgh", "ijkl"],
    "abcd\nefgh\nijkl",
  ],
  [
    "{ $lines: { $from: any.json }, $maxLength: 13 }",
    ["abcd", "efgh", "ijkl"],
    "abcd\nefgh\nij…",
  ],
  [
    "{ $lines: { $from: any.json }, $maxLength: 15 }",
    ["abcd", "efgh", "ijkl"],
    "abcd\nefgh\nijkl",
  ],
  [
    "{ $lines: { $from: any.json }, $maxLength: 20 }",
    ["abcd", "efgh", "ijkl", "mnop", "q"],
    "abcd\nefgh\nAnd 3 more",
  ],
  [
    "{ $lines: { $from: any.json }, $maxLength: 16 }",
    Array.from("abcdefghijkl"),
    "a\nb\nc\nAnd 9 more",
  ],
  [
    "{ $lines: { $from: any.json }, $maxLength: 12 }",
    ["a\r", "abcdefghijklmnop"],
    "a\r\nAnd 1 more",
  ],
  // Not even the first line fits.
  [
    "{ $lines: { $from: any.json }, $maxLength: 5 }",
    ["😀😀😀😀😀😀", "b"],
    "😀😀😀😀…",
  ],
  ["{ $lines: { $from: any.json }, $maxLength: 1 }", ["ab"], "…"],
  ["{ $lines: { $from: any.json }, $maxLength: 2 }", ["👩‍💻ab"], "👩‍💻…"],
  ["{ $lines: { $from: any.json }, $maxLength: 2 }", ["éa"], "éa"],
])("%s of %j is %j", (output, json, text) =>
  Effect.gen(function* () {
    expect(yield* outputOf(output, json)).toEqual(
      text === undefined ? { b: 1 } : { a: text, b: 1 },
    );
  }).pipe(Effect.runPromise),
);

test("a reason that is no text is a mistake of the step", () =>
  Effect.gen(function* () {
    const flow = yield* made(
      `description: Test.\nsteps: [{ id: any, run: give, with: { json: [1] } }, { id: m, match: { $from: any.json }, cases: [{ matches: [1], steps: [{ id: stop, fail: { $from: any.json } }] }], else: skip }]\noutput: { a: 1 }`,
    );
    expect(yield* callOf(flow)("flow")).toEqual({
      _tag: "StepRefused",
      step: "m/stop",
      reason: "fail needs a text",
    });
    const same = yield* made(
      `description: Test.\nsteps: [{ id: any, run: give, with: { json: "a\\nb" } }, { id: m, match: { $from: any.json }, cases: [{ matches: { $lines: [a, b] }, output: yes }], else: skip }]\noutput: { a: { $from: m } }`,
    );
    expect(yield* callOf(same)("flow")).toEqual({ a: "yes" });
  }).pipe(Effect.runPromise));
