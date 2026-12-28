import { expect, test } from "bun:test";
import { ConfigProvider, Effect, Layer, Option, Schema } from "effect";
import {
  Ability,
  type AbilityImplementation,
  type AbilityKey,
  type RunLog as Log,
} from "suco";
import { Catalogue } from "suco/catalogue";
import { RunLog } from "suco/runs";
import { AbilityStates, memoryStatesLayer } from "suco/state";
import { readWorkflow, workflowAbility } from "../src/index.ts";

class Unavailable extends Schema.TaggedError<Unavailable>()("Unavailable", {
  reason: Schema.String,
}) {}
class Ping extends Ability("ping", {
  description: "Does it answer?",
  effect: "reads",
  input: { host: Schema.String },
  output: { host: Schema.String, up: Schema.Boolean, delay: Schema.Number },
  errors: [Unavailable],
  secrets: { PING_KEY: "A test key" },
}) {}
const PingImplementation = Ping.implement(
  Effect.succeed(({ host }) =>
    host === "broken"
      ? Unavailable.make({ reason: "no route" })
      : Effect.succeed({ host, up: !host.startsWith("down"), delay: 5 }),
  ),
);

type Implementation = AbilityImplementation<never, AbilityKey<string> | Log>;
const made = (
  text: string,
  name = "flow",
  abilities: ReadonlyArray<Implementation> = [PingImplementation],
) =>
  readWorkflow(text, "yaml").pipe(
    Effect.flatMap((file) => workflowAbility(name, file, abilities)),
  );
/** Call one of `flows` as an agent does. The state stays from call to call. */
const callOf =
  (...flows: ReadonlyArray<Implementation>) =>
  (name: string, input: unknown) =>
    Catalogue.use(({ get }) => get(name)).pipe(
      Effect.flatMap(({ invoke }) => invoke(input)),
      Effect.catchTag("AbilityFailed", ({ error }) => Effect.succeed(error)),
      Effect.provide(
        Catalogue.layer<AbilityKey<string> | Log>(
          [PingImplementation],
          flows,
        ).pipe(Layer.provide(RunLog.layerNoop)),
      ),
    );
const withMemory = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(Effect.provide(memoryStatesLayer), Effect.runPromise);

/** Which hosts are down, and which of them were not at the last call? */
const NEW_DOWN = `
description: Test.
keepResults: 3
input:
  hosts: { type: array, items: { type: string } }
  team: { type: string, default: ops }
steps:
  - id: down
    each: { $from: input.hosts }
    as: host
    steps:
      - { id: ping, run: ping, with: { host: { $from: host } } }
      - id: one
        match: { $from: ping.up }
        cases: [{ matches: false, output: { $from: host } }]
        else: skip
    output: { $from: one }
  - id: new
    each: { $from: down }
    as: host
    steps:
      - id: isNew
        match: { $from: host }
        cases:
          - matches: { $not: { $in: { $from: last.output.down } } }
            output: { $from: host }
        else: skip
    output: { $from: isNew }
output: { down: { $from: down }, new: { $from: new }, since: { $from: last.at } }
`;
const SINCE = expect.stringMatching(/^\d{4}-\d\d-\d\dT/u);

test("a workflow with last can fail without an output", () =>
  Effect.gen(function* () {
    const flow = yield* made(`description: Test.
keepResults: 1
steps:
  - id: decide
    match: { $from: last.at }
    cases:
      - matches: { $exists: true }
        steps: [{ id: again, fail: { $from: last.at } }]
    else: { steps: [{ id: first, fail: no history }] }`);
    expect(yield* callOf(flow)("flow", {})).toMatchObject({
      _tag: "WorkflowFailed",
      step: "decide/first",
      reason: "no history",
    });
  }).pipe(Effect.provide(memoryStatesLayer), Effect.runPromise));

test("last is the last result with the same input", () =>
  withMemory(
    Effect.gen(function* () {
      const call = callOf(yield* made(NEW_DOWN));
      const run = (hosts: ReadonlyArray<string>, more = {}) =>
        call("flow", { hosts, ...more });
      const both = ["down.a", "down.b"];
      expect(yield* run(both)).toEqual({ down: both, new: both });
      const nothing = { down: both, new: [], since: SINCE };
      expect(yield* run(both)).toEqual(nothing);
      // It is the same input with the default.
      expect(yield* run(both, { team: "ops" })).toEqual(nothing);
      for (const more of [{}, { team: "web" }]) {
        const hosts = [...both, "up", ...Object.keys(more)];
        expect(yield* run(hosts, more)).toEqual({ down: both, new: both });
      }
      // Another input came between.
      expect(yield* run(both)).toEqual(nothing);
      // A call that fails keeps nothing.
      expect(yield* run(["down.a", "broken"])).toMatchObject({
        _tag: "Unavailable",
      });
      expect(yield* run(["down.a", "broken"])).toMatchObject({
        _tag: "Unavailable",
      });
    }),
  ));

test("last compares the defaults in force at each call", () =>
  withMemory(
    Effect.gen(function* () {
      const hosts = ["down.a"];
      yield* callOf(yield* made(NEW_DOWN))("flow", { hosts });
      const call = callOf(
        yield* made(NEW_DOWN.replace("default: ops", "default: web")),
      );
      expect(yield* call("flow", { hosts })).toEqual({
        down: hosts,
        new: hosts,
      });
      expect(yield* call("flow", { hosts, team: "ops" })).toEqual({
        down: hosts,
        new: [],
        since: SINCE,
      });
    }),
  ));

test("a step that receives all of last gets only at and output", () =>
  withMemory(
    Effect.gen(function* () {
      class Echo extends Ability("echo", {
        description: "Return JSON.",
        effect: "reads",
        input: { json: Schema.Json },
        output: { json: Schema.Json },
      }) {}
      const echo = Echo.implement(
        Effect.succeed(({ json }) => Effect.succeed({ json })),
      );
      const flow = yield* made(
        `description: Test.
keepResults: 1
input: { team: { type: string } }
steps:
  - id: previous
    match: { $from: last }
    cases:
      - matches: { $exists: true }
        steps: [{ id: copy, run: echo, with: { json: { $from: last } } }]
        output: { $from: copy.json }
    else: skip
output: { ok: true, previous: { $from: previous } }`,
        "flow",
        [echo],
      );
      const call = callOf(echo, flow);
      yield* call("flow", { team: "ops" });
      expect(yield* call("flow", { team: "ops" })).toEqual({
        ok: true,
        previous: { at: SINCE, output: { ok: true } },
      });
    }),
  ));

test("last does not mistake a hidden field name for an omitted default", () =>
  withMemory(
    Effect.gen(function* () {
      const call = callOf(yield* made(NEW_DOWN.replace("team:", "teamName:")));
      const hosts = ["down.a"];
      yield* call("flow", { hosts, teamName: "web" });
      expect(yield* call("flow", { hosts, teamName: "ops" })).toEqual({
        down: hosts,
        new: hosts,
      });
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({ PING_KEY: "teamName" }),
        ),
      ),
    ),
  ));

test("last never treats a hidden input as a literal marker", () =>
  withMemory(
    Effect.gen(function* () {
      const call = callOf(yield* made(NEW_DOWN));
      const hosts = ["down.a"];
      const first = { down: hosts, new: hosts };
      for (const team of ["ops", "web", "test-secret", "<redacted>"]) {
        expect(yield* call("flow", { hosts, team })).toEqual(first);
      }
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({ PING_KEY: "test-secret" }),
        ),
      ),
    ),
  ));

test("a workflow finds its last result under each name, and from each caller", () =>
  withMemory(
    Effect.gen(function* () {
      const flow = yield* made(NEW_DOWN);
      const outer = yield* made(
        `description: Test.\nsteps: [{ id: a, run: flow, with: { hosts: [down.a] } }]\noutput: { new: { $from: a.new } }`,
        "outer",
        [flow],
      );
      expect(outer.contract.errors.map(({ identifier }) => identifier)).toEqual(
        ["Unavailable", "StepRefused", "StateUnavailable"],
      );
      const call = callOf(flow, outer);
      const other = callOf(flow.withName("laranja/flow"));
      const input = { hosts: ["down.a"] };
      const first = { new: ["down.a"] };
      expect(yield* call("flow", input)).toMatchObject(first);
      expect(yield* call("outer", {})).toEqual({ new: [] });
      expect(yield* other("laranja/flow", input)).toMatchObject(first);
      expect(yield* other("laranja/flow", input)).toMatchObject({ new: [] });
    }),
  ));

test("a result of an older version can have other fields", () =>
  withMemory(
    Effect.gen(function* () {
      const input = { hosts: ["down.a"] };
      const older = NEW_DOWN.replace("output: { down:", "output: { gone:");
      const old = yield* made(
        older.replaceAll("last.output.down", "input.hosts"),
      );
      expect(yield* callOf(old)("flow", input)).toMatchObject({ new: [] });
      const call = callOf(yield* made(NEW_DOWN));
      expect(yield* call("flow", input)).toMatchObject({ new: ["down.a"] });
      expect(yield* call("flow", input)).toMatchObject({ new: [] });
    }),
  ));

const FIRST = "[{ id: a, run: ping, with: { host: up } }]";
test("last reads escaped keys and ignores rows without inputIntact", () =>
  withMemory(
    Effect.gen(function* () {
      const flow = yield* made(
        `description: Test.\nkeepResults: 2\nsteps: ${FIRST}\noutput: { $$schema: current, previous: { $from: last.output.$schema } }`,
      );
      yield* (yield* AbilityStates).slot("flow.results", "project").modify(() =>
        Effect.succeed([
          undefined,
          Option.some([
            {
              at: "2026-01-01T00:00:00Z",
              input: {},
              output: { $schema: "old" },
            },
          ]),
        ]),
      );
      const call = callOf(flow);
      expect(yield* call("flow", {})).toEqual({ $schema: "current" });
      expect(yield* call("flow", {})).toEqual({
        $schema: "current",
        previous: "current",
      });
    }),
  ));

test("last shares one StateUnavailable contract and rejects conflicting fields", () =>
  Effect.gen(function* () {
    class Same extends Schema.TaggedError<Same>()("StateUnavailable", {
      ability: Schema.String,
      reason: Schema.String,
    }) {}
    class Other extends Schema.TaggedError<Other>()("StateUnavailable", {
      code: Schema.Int,
    }) {}
    class Numeric extends Schema.TaggedError<Numeric>()("StateUnavailable", {
      ability: Schema.String,
      reason: Schema.NumberFromString,
    }) {}
    const make = (error: typeof Same | typeof Other | typeof Numeric) => {
      class Read extends Ability("read", {
        description: "Test.",
        effect: "reads",
        input: {},
        output: {},
        errors: [error],
      }) {}
      return made(
        `description: Test.\nkeepResults: 1\nsteps: [{ id: a, run: read }]\noutput: { at: { $from: last.at } }`,
        "flow",
        [Read.implement(Effect.succeed(() => Effect.succeed({})))],
      );
    };
    expect(
      (yield* make(Same)).contract.errors.map(({ identifier }) => identifier),
    ).toEqual(["StateUnavailable", "StepRefused"]);
    for (const error of [Other, Numeric]) {
      const refused = yield* make(error).pipe(Effect.flip);
      expect(refused.problems.join(" ")).toContain(
        "another error with the name StateUnavailable",
      );
    }
  }).pipe(Effect.runPromise));
const fileOf = (steps: string, output: string, keep = "keepResults: 1") =>
  `description: Test.\n${keep}\ninput: { all: { type: array, items: { type: object, properties: { a: { type: string } } }, default: [] } }\nsteps: ${steps}\noutput: ${output}`;
const hasIt = (list: string, of = "a.host") =>
  `[{ id: a, run: ping, with: { host: up } }, { id: m, match: { $from: ${of} }, cases: [{ matches: { $in: ${list} }, output: yes }], else: skip }]`;

test("without a state that it can read, only a workflow that needs last fails, and does nothing", () =>
  Effect.gen(function* () {
    const uses = yield* made(NEW_DOWN);
    const only = yield* made(fileOf(FIRST, "{ up: { $from: a.up } }"), "only");
    // Here it is only the name of a step.
    const step = yield* made(
      fileOf(FIRST.replace("a,", "last,"), "{ up: { $from: last.up } }", ""),
      "step",
    );
    const call = callOf(uses, only, step);
    // A step that fails would give another error.
    expect(yield* call("flow", { hosts: ["broken"] })).toMatchObject({
      _tag: "StateUnavailable",
    });
    expect(yield* call("only", {})).toEqual({ up: true });
    expect(yield* call("step", {})).toEqual({ up: true });
    expect(uses.contract.errors.map(({ identifier }) => identifier)).toContain(
      "StateUnavailable",
    );
    expect(only.contract.errors.map(({ identifier }) => identifier)).toEqual([
      "Unavailable",
      "StepRefused",
    ]);
  }).pipe(
    Effect.provideService(AbilityStates, AbilityStates.defaultValue()),
    Effect.runPromise,
  ));

const inCase = (asked: string) =>
  `[{ id: a, run: ping, with: { host: up } }, { id: m, match: { $from: last }, cases: [{ matches: ${asked}, steps: [{ id: e, each: { $from: last.output.hosts }, as: h, output: { $from: h } }] }], else: skip }]`;
test.each([
  [
    fileOf(
      FIRST,
      "{ was: { $from: last.output.was }, at: { $from: last.at } }",
    ),
    "",
  ],
  [
    fileOf(FIRST, "{ was: { $from: last.output.was } }", ""),
    "output.was: last is the last result that Suco has kept, so this needs keepResults at the top of the file",
  ],
  [
    fileOf(FIRST, "{ was: { $from: last.output.is } }"),
    'output.was: an object has no field "is"',
  ],
  // It would always be the same as the input now.
  [
    fileOf(FIRST, "{ was: { $from: last.input } }"),
    'output.was: an object has no field "input"',
  ],
  [
    fileOf(FIRST, '{ was: { $text: ["At ", { $from: last.at }] } }'),
    "output.was.$text[1]: it can be missing",
  ],
  [
    fileOf(
      "[{ id: e, each: { $from: last.output.hosts }, as: h, output: 1 }]",
      "{ hosts: 1 }",
    ),
    "steps[0].each: it can be missing",
  ],
  [
    fileOf(inCase("{ output: { hosts: { $exists: true } } }"), "{ hosts: 1 }"),
    "",
  ],
  [
    fileOf(inCase("{ at: { $exists: true } }"), "{ hosts: 1 }"),
    "steps[1].cases[0].steps[0].each: it can be missing",
  ],
  // What is in a list is there.
  [
    fileOf(
      "[{ id: m, match: { $from: last.at }, cases: [{ matches: { $in: { $from: last.output.days } }, output: { $text: [{ $from: last.at }] } }], else: skip }]",
      "{ days: 1 }",
    ),
    "",
  ],
  // Without keepResults, a step can have this name.
  [
    fileOf(
      "[{ id: last, run: ping, with: { host: up } }]",
      "{ up: { $from: last.up } }",
      "",
    ),
    "",
  ],
  [
    fileOf("[{ id: last, run: ping, with: { host: up } }]", "{ up: 1 }"),
    'steps[0].id: there is already something with the name "last"',
  ],
  [fileOf(hasIt("{ $from: last.output.hosts }"), "{ hosts: 1 }"), ""],
  [
    fileOf(hasIt("{ $from: input.all }", "input.all"), "{ hosts: 1 }"),
    "a list is never an object",
  ],
  [
    fileOf(hasIt("{ $from: input.all }"), "{ hosts: 1 }"),
    "a text is never an object",
  ],
  [fileOf(hasIt("{ $from: a.up }"), "{ hosts: 1 }"), "$in needs a list"],
  [fileOf(hasIt("{ $text: [a] }"), "{ hosts: 1 }"), "$in needs a list"],
])("Suco checks last and $in in %s", (text, problem) =>
  Effect.gen(function* () {
    const problems = yield* made(text).pipe(
      Effect.as<ReadonlyArray<string>>([]),
      Effect.catchTag("WorkflowInvalid", (error) =>
        Effect.succeed(error.problems),
      ),
    );
    expect(problems).toHaveLength(problem === "" ? 0 : 1);
    expect(problems.join("\n")).toContain(problem);
  }).pipe(Effect.runPromise),
);

test("a list from outside has only data, and no conditions", () =>
  Effect.gen(function* () {
    const text = `
description: Test.
input: { one: { type: string }, file: { type: array, items: { type: string } } }
steps:
  - { id: any, run: give, with: { json: { $from: input.file } } }
  - id: is
    match: { $from: input.one }
    cases: [{ matches: { $in: { $from: any.json } }, output: yes }]
    else: { output: no }
output: { is: { $from: is } }`;
    for (const [json, expected] of [
      [["b", "a"], "yes"],
      [["b"], "no"],
      [[{ $not: "b" }, { $exists: true }, { $from: "input.one" }], "no"],
      ["a", "no"],
      [{ 0: "a" }, "no"],
    ] as const) {
      class Give extends Ability("give", {
        description: "Give something.",
        effect: "reads",
        input: { json: Schema.Json },
        output: { json: Schema.Json },
      }) {}
      const give = Give.implement(
        Effect.succeed(() => Effect.succeed({ json })),
      );
      const flow = yield* made(text, "flow", [give]);
      expect(yield* callOf(give, flow)("flow", { one: "a", file: [] })).toEqual(
        {
          is: expected,
        },
      );
    }
  }).pipe(Effect.runPromise));
