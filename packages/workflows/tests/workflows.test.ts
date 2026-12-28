import { expect, test } from "bun:test";
import {
  Cause,
  Clock,
  ConfigProvider,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  Tracer,
} from "effect";
import { TestClock } from "effect/testing";
import {
  Ability,
  type AbilityImplementation,
  type AbilityKey,
  SecretMissing,
} from "suco";
import { Catalogue } from "suco/catalogue";
import { RunLog } from "suco/runs";
import { memoryStatesLayer } from "suco/state";
import { abilitiesIn, readWorkflow, workflowAbility } from "../src/index.ts";

class Unavailable extends Schema.TaggedError<Unavailable>()("Unavailable", {
  reason: Schema.String,
}) {}
class Denied extends Schema.TaggedError<Denied>()("Denied", {
  team: Schema.String,
}) {}

const Host = Schema.String.check(Schema.isPattern(/^[a-z][a-z.]*$/u));
class Ping extends Ability("ping", {
  description: "Does it answer?",
  effect: "reads",
  input: { host: Host, times: Schema.optionalKey(Schema.Int) },
  output: { host: Host, up: Schema.Boolean, delay: Schema.Number },
  errors: [Unavailable],
}) {}
const PingImplementation = Ping.implement(
  Effect.succeed(({ host }) =>
    host.startsWith("broken")
      ? Unavailable.make({ reason: `no route to ${host}` })
      : Effect.succeed({ host, up: !host.startsWith("down"), delay: 5 }),
  ),
);
class Report extends Ability("report", {
  description: "Make sure that there is an issue.",
  effect: "writes",
  input: { team: Schema.Literals(["ENG", "OPS"]), title: Schema.String },
  output: { issue: Schema.Struct({ id: Schema.String, title: Schema.String }) },
  errors: [Denied, Unavailable],
}) {}
const ReportImplementation = Report.implement(
  Effect.succeed(({ team, title }) =>
    title.includes("secret")
      ? Denied.make({ team })
      : Effect.succeed({ issue: { id: `${team}-1`, title } }),
  ),
);
class ReadAny extends Ability("read-any", {
  description: "Give what it gets.",
  effect: "reads",
  input: { json: Schema.Json },
  output: { value: Schema.Json, note: Schema.optionalKey(Schema.String) },
}) {}
const ReadAnyImplementation = ReadAny.implement(
  Effect.succeed(({ json }) => Effect.succeed({ value: json })),
);
interface Tree {
  readonly name: string;
  readonly under: ReadonlyArray<Tree>;
}
const Tree: Schema.Codec<Tree> = Schema.Struct({
  name: Schema.String,
  under: Schema.Array(Schema.suspend(() => Tree)),
});
const Numbered = Schema.Struct({ id: Schema.Number });
const Size = Schema.Struct({
  // A text is good for the first, and never for the second.
  wide: Schema.Union([Numbered, Schema.Struct({ id: Schema.String })]),
  high: Numbered,
});
class Grow extends Ability("grow", {
  description: "Put a tree below a new one.",
  effect: "reads",
  input: {
    tree: Schema.optionalKey(Tree),
    names: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    size: Schema.optionalKey(Size),
  },
  output: {
    tree: Tree,
    sizes: Schema.Array(Schema.String),
    label: Schema.Struct({ id: Schema.String }),
    counts: Schema.Record(Schema.String, Schema.Number),
    size: Schema.optionalKey(Size),
    pair: Schema.optionalKey(Schema.Tuple([Schema.String, Schema.Number])),
    numbers: Schema.Number.pipe(Schema.Array, Schema.optionalKey),
    // Any number of texts, and then one number.
    ending: Schema.TupleWithRest(Schema.Tuple([]), [
      Schema.String,
      Schema.Number,
    ]).pipe(Schema.optionalKey),
  },
}) {}
const GrowImplementation = Grow.implement(
  Effect.succeed(({ tree }) =>
    Effect.succeed({
      tree: { name: "top", under: tree ? [tree] : [] },
      sizes: [],
      label: { id: "a" },
      counts: { host: 1 },
    }),
  ),
);
class Look extends Ability("look", {
  description: "Look at a website.",
  effect: "reads",
  input: { days: Schema.optionalKey(Schema.Int) },
  output: {
    certificate: Schema.NullOr(Schema.Struct({ days: Schema.Int })),
    problem: Schema.optionalKey(Schema.String),
    page: Schema.optionalKey(Schema.Struct({ title: Schema.String })),
  },
}) {}
const LookImplementation = Look.implement(
  Effect.succeed(({ days }) =>
    Effect.succeed(
      days === undefined
        ? { certificate: null, problem: "refused" }
        : { certificate: { days } },
    ),
  ),
);
const ABILITIES = [
  LookImplementation,
  PingImplementation,
  ReportImplementation,
  ReadAnyImplementation,
  GrowImplementation,
];

/** Some can be workflows, which have any name. */
type Abilities = ReadonlyArray<
  AbilityImplementation<never, AbilityKey<string> | RunLog>
>;

const made = (text: string, abilities: Abilities = ABILITIES) =>
  readWorkflow(text, "yaml").pipe(
    Effect.flatMap((file) => workflowAbility("flow", file, abilities)),
  );

/** Run a workflow as an agent does, and get its output or its error as JSON. */
const run = (
  text: string,
  input: unknown = {},
  abilities: Abilities = ABILITIES,
) =>
  Effect.gen(function* () {
    const flow = yield* made(text, abilities);
    return yield* Catalogue.use(({ get }) => get("flow")).pipe(
      Effect.flatMap(({ invoke }) => invoke(input)),
      Effect.catchTag("AbilityFailed", ({ error }) => Effect.succeed(error)),
      Effect.provide(
        Catalogue.layer([...abilities, flow]).pipe(
          Layer.provide(RunLog.layerNoop),
        ),
      ),
    );
  });

const DOWN_HOSTS = `
description: Which hosts are down? Makes sure that each of them has an issue.
input:
  team: { type: string, enum: [ENG, OPS] }
  hosts: { type: array, items: { type: string } }
steps:
  - id: checks
    each: { $from: input.hosts }
    as: host
    steps:
      - id: ping
        run: ping
        with: { host: { $from: host } }
      - id: report
        match: { $from: ping }
        cases:
          - matches: { up: false }
            steps:
              - id: ensure
                run: report
                with:
                  team: { $from: input.team }
                  title: { $text: ["Host ", { $from: host }, " does not answer"] }
                catch:
                  Denied: { output: { denied: { $from: error.team } } }
            output:
              host: { $from: host }
              issue: { $from: ensure.issue.id }
              denied: { $from: ensure.denied }
        else: skip
    output: { $from: report }
output:
  down: { $from: checks }
`;

test("a workflow loops, branches, catches, and has a contract of its own", () =>
  Effect.gen(function* () {
    const hosts = ["shop", "down", "down.secret"];
    const input = { team: "ENG", hosts };
    expect(yield* run(DOWN_HOSTS, input)).toEqual({
      down: [
        { host: "down", issue: "ENG-1" },
        { host: "down.secret", denied: "ENG" },
      ],
    });
    // What nobody caught is the error of the ability. The check could not know the last one.
    expect(yield* run(DOWN_HOSTS, { team: "ENG", hosts: ["broken"] })).toEqual({
      _tag: "Unavailable",
      reason: "no route to broken",
    });
    expect(
      yield* run(DOWN_HOSTS, { team: "ENG", hosts: ["shop", "-f"] }),
    ).toMatchObject({ _tag: "StepRefused", step: "checks[1]/ping" });
    const wrong = yield* Effect.flip(run(DOWN_HOSTS, { team: "X", hosts }));
    expect(wrong).toMatchObject({ _tag: "InvalidAbilityInput" });

    const { contract } = yield* made(DOWN_HOSTS);
    expect(contract).toMatchObject({ name: "flow", effect: "writes" });
    expect(contract.uses.map(({ name }) => name)).toEqual(["ping", "report"]);
    expect(contract.errors.map(({ identifier }) => identifier)).toEqual([
      "Unavailable",
      "StepRefused",
    ]);
    const text = { type: "string" };
    expect(Schema.toJsonSchemaDocument(contract.output).schema).toMatchObject({
      required: ["down"],
      properties: {
        down: {
          items: {
            required: ["host"],
            properties: { host: text, issue: text, denied: text },
          },
        },
      },
    });
  }).pipe(Effect.runPromise));

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Json));
const given = { host: "a", hosts: [] };
const flowOf = (steps: string, output = "{}") =>
  `description: Test.
input:
  host: { type: string }
  hosts: { type: array, items: { type: string } }
  count: { type: integer, default: 3 }
  odd: { type: object, properties: { value: { type: integer }, note: { type: integer }, "a.b": { type: string }, a: { type: object, properties: { b: { type: string } } } }, required: [value], default: { value: 1 } }
steps: ${steps}
output: ${output}
`;

const waiting = (until: string, caught = "") => `
description: Test.
steps:
  - id: site
    run: probe
    until: ${until}
    ${caught}
  - { id: next, run: probe, with: { next: true } }
output: { answer: { $from: site } }
`;

class Probe extends Ability("probe", {
  description: "Check if the site is up.",
  effect: "reads",
  input: { next: Schema.optionalKey(Schema.Boolean) },
  output: { ok: Schema.Boolean, note: Schema.String },
  errors: [Unavailable, SecretMissing],
  secrets: { PROBE_TOKEN: "the token for the site" },
}) {}

test.each([
  ["first answer fits", 0, [0], "0"],
  ["third answer fits", 10, [0, 5000, 10000], "10000"],
  ["error ends the workflow", 2, [0, 2000], null],
  ["caught error counts as an answer", 2, [0, 2000], "no route"],
  ["no answer fits", 5, [0, 2000, 4000], null],
])("until: %s", (_name, at, calls, note) =>
  Effect.gen(function* () {
    const tried: Array<number> = [];
    const later = yield* Ref.make(false);
    const probe = Probe.implement(
      Effect.succeed(
        Effect.fnUntraced(function* ({ next }, { secrets }) {
          if (next) {
            yield* Ref.set(later, true);
            return { ok: true, note: "next" };
          }
          const time = yield* Clock.currentTimeMillis;
          tried.push(time);
          if (at === 2 && time === 2000) {
            return yield* Unavailable.make({ reason: "no route" });
          }
          const note =
            at === 5
              ? `${time} ${Redacted.value(yield* secrets.PROBE_TOKEN)} ${"x".repeat(2200)}`
              : String(time);
          return { ok: time === at * 1000, note };
        }),
      ),
    );
    const file = waiting(
      `{ matches: { ok: true }, seconds: ${at === 5 ? 5 : 15}${at === 10 ? "" : ", every: 2"} }`,
      note === "no route"
        ? "catch: { Unavailable: { output: { ok: true, note: { $from: error.reason } } } }"
        : "",
    );
    const fiber = yield* run(file, {}, [probe]).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { PROBE_TOKEN: 'fake"token' } }),
        ),
      ),
      Effect.forkChild,
    );
    if (at === 5) {
      yield* TestClock.adjust("4 seconds");
      expect(fiber.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 second");
    } else if (at > 0) {
      yield* TestClock.adjust(`${at} seconds`);
    }
    const result = yield* Fiber.join(fiber);
    expect(tried).toEqual([...calls]);
    expect(yield* Ref.get(later)).toBe(note !== null);
    if (at === 5) {
      expect(result).toEqual({
        _tag: "StepRefused",
        step: "site",
        reason: `After 5 seconds, probe still says ${'{"ok":false,"note":"4000 <redacted> '.padEnd(2000, "x")}`,
      });
    } else {
      expect(result).toEqual(
        note !== null
          ? { answer: { ok: true, note } }
          : { _tag: "Unavailable", reason: "no route" },
      );
    }
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise),
);

test("until: if the time is up, the last error of the ability is there, also if the step catches it", () =>
  Effect.gen(function* () {
    const probe = Probe.implement(
      Effect.succeed(() => Unavailable.make({ reason: "connection refused" })),
    );
    const fiber = yield* run(
      waiting(
        "{ matches: { ok: true }, seconds: 7 }",
        "catch: { Unavailable: { output: { ok: false, note: wait } } }",
      ),
      {},
      [probe],
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust("7 seconds");
    expect(yield* Fiber.join(fiber)).toEqual({
      _tag: "StepRefused",
      step: "site",
      reason:
        'After 7 seconds, probe still says {"_tag":"Unavailable","reason":"connection refused"}',
    });
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

test.each(["times out", "is interrupted"])(
  "until: a call that hangs %s",
  (action) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      const probe = Probe.implement(
        Effect.succeed(() =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
          ),
        ),
      );
      const fiber = yield* run(
        waiting("{ matches: { ok: true }, seconds: 2 }"),
        {},
        [probe],
      ).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      if (action === "times out") {
        yield* TestClock.adjust("2 seconds");
        expect(yield* Fiber.join(fiber)).toEqual({
          _tag: "StepRefused",
          step: "site",
          reason: "After 2 seconds, probe gave no answer",
        });
      } else {
        yield* Fiber.interrupt(fiber);
        const exit = yield* Fiber.await(fiber);
        expect(
          Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause),
        ).toBe(true);
      }
      expect(yield* Deferred.isDone(stopped)).toBe(true);
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise),
);

test.each([
  [
    "run: report, with: { team: ENG, title: Test }, until: { matches: {}, seconds: 2 }",
    "only repeat an ability that reads",
  ],
  [
    "run: ping, with: { host: shop }, until: { matches: { up: 5 }, seconds: 2 }",
    'until.matches: "up"',
  ],
  [
    "run: ping, with: { host: shop }, until: { matches: {}, seconds: 2 }, catch: { Unavailable: { steps: [], output: {} } }",
    "catch can only have an output",
  ],
  [
    "run: ping, with: { host: shop }, until: { matches: {}, seconds: 5, every: 10 }",
    "until.every: every is longer than seconds",
  ],
  [
    "run: ping, with: { host: shop }, until: { matches: {}, seconds: 2 }, catch: { Unavailable: {} }",
    "catch can only have an output",
  ],
])("until rejects %s", (step, problem) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(made(flowOf(`[{ id: a, ${step} }]`)));
    expect(error.problems.join("\n")).toContain(problem);
  }).pipe(Effect.runPromise),
);

test.each([
  ["matches: {}", "seconds: this is missing"],
  ["matches: {}, seconds: 3601", "seconds:"],
  ["matches: {}, seconds: 0", "seconds:"],
  ["matches: {}, seconds: 1, every: 601", "every:"],
  ["matches: {}, seconds: 1, every: 0", "every:"],
])("until rejects these seconds: %s", (until, problem) =>
  Effect.gen(function* () {
    const file = waiting(`{ ${until} }`);
    const error = yield* Effect.flip(readWorkflow(file, "yaml"));
    expect(error.problems.join("\n")).toContain(`until.${problem}`);
  }).pipe(Effect.runPromise),
);

const PING = "{ id: ping, run: ping, with: { host: { $from: input.host } } }";
const matching = (matches: string, of = "ping") =>
  `[${PING}, { id: m, match: { $from: ${of} }, cases: [{ matches: ${matches}, output: yes }], else: { output: no } }]`;
/** The case is in the fifth step, and its text needs the value of `used`. */
const inCase = (of: string, matches: string, used = "a.label.id") =>
  `[{ id: a, run: grow }, { id: b, run: read-any, with: { json: 1 } }, { id: c, run: grow }, { id: look, run: look },
    { id: m, match: { $from: ${of} }, cases: [{ matches: ${matches}, output: { text: { $text: [{ $from: ${used} }] } } }], else: skip }]`;

test.each([
  ["[{ id: a, run: nope }]", "{}", 'steps[0].run: there is no ability "nope"'],
  ["[{ id: a, run: ping }]", "{}", 'steps[0].with: ping needs "host"'],
  [
    "[{ id: a, run: ping, with: { host: a, hots: b } }]",
    "{}",
    "steps[0].with.hots: ping has no such input, only host, times",
  ],
  [
    "[{ id: a, run: ping, with: { host: -bad } }]",
    "{}",
    "steps[0].with.host: Expected a string matching",
  ],
  [
    "[{ id: a, run: ping, with: { host: { $from: input.count } } }]",
    "{}",
    "steps[0].with.host: a number is not a text",
  ],
  [
    "[{ id: a, run: report, with: { team: { $from: input.host }, title: a } }]",
    "{}",
    'steps[0].with.team: a text is not "ENG" or "OPS"',
  ],
  [
    "[{ id: a, run: ping, with: { host: { $from: later.host } } }]",
    "{}",
    'steps[0].with.host: there is no "later" before this, only input',
  ],
  [
    `[${PING}]`,
    "{ a: { $from: ping.nope } }",
    'output.a: an object has no field "nope"',
  ],
  [
    `[${PING}, ${PING}]`,
    "{}",
    'steps[1].id: there is already something with the name "ping"',
  ],
  [`[{ id: input, each: [1], as: x }]`, "{}", "steps[0].id: there is already"],
  [`[{ id: a, each: [1], as: error }]`, "{}", "steps[0].as: there is already"],
  [
    "[{ id: a, each: { $from: input.host }, as: x }]",
    "{}",
    "steps[0].each: a text is not a list",
  ],
  [
    "[{ id: a, run: ping, with: { host: a }, catch: { Oops: {} } }]",
    "{}",
    "steps[0].catch.Oops: ping has no such error, only Unavailable",
  ],
  [
    "[{ id: a, run: read-any, with: { json: 1 } }, { id: b, run: ping, with: { host: { $from: a.note } } }]",
    "{}",
    "steps[1].with.host: it can be missing",
  ],
  [
    `[${PING}, { id: m, match: { $from: ping.up }, cases: [{ matches: true, output: a }], else: skip }, { id: b, run: ping, with: { host: { $from: m } } }]`,
    "{}",
    "steps[2].with.host: it can be missing",
  ],
  [
    `[${PING}]`,
    "{ a: { $text: [{ $from: ping }] } }",
    "output.a.$text[0]: an object cannot be a part of a text",
  ],
  [`[${PING}]`, "{ a: { $form: ping } }", "output.a: Suco does not know $form"],
  [
    `[${PING}]`,
    "{ a: { $from: ping, b: 1 } }",
    "output.a: $from must be alone",
  ],
  ["[{ id: a, each: [1], as: x }]", "{ a: { $from: a } }", ""],
  [
    "[{ id: m, match: 1, cases: [{ matches: 1 }], else: skip }]",
    "{ a: { $from: m } }",
    'output.a: "m" never has a value',
  ],
  [
    "[{ id: a, run: grow }, { id: b, run: grow, with: { tree: { $from: a.tree } } }]",
    "{}",
    "",
  ],
  [
    "[{ id: a, run: grow }, { id: b, run: grow, with: { tree: { name: 1, under: { $from: a.tree.under } } } }]",
    "{}",
    'steps[1].with.tree: "name": 1 is not a text',
  ],
  [
    "[{ id: a, run: grow }, { id: b, run: grow, with: { tree: { name: a, under: { $from: a.sizes } } } }]",
    "{}",
    'steps[1].with.tree: "under": a text is not an object',
  ],
  [
    "[{ id: a, run: grow }, { id: b, run: grow, with: { size: { wide: { $from: a.label }, high: { $from: a.label } } } }]",
    "{}",
    'steps[1].with.size: "high": "id": a text is not a number',
  ],
  [
    "[{ id: a, run: grow }, { id: b, run: grow, with: { names: { $from: a.counts } } }]",
    "{}",
    "steps[1].with.names: a number is not a text",
  ],
  [
    "[{ id: a, run: grow }, { id: b, run: grow, with: { tree: { $from: a.counts } } }]",
    "{}",
    'steps[1].with.tree: "name": a number is not a text',
  ],
  [
    "[{ id: a, run: grow, with: { size: { wide: { id: 1 }, high: { id: 1, x: 1 } } } }]",
    "{}",
    "steps[0].with.size: Expected no excess property",
  ],
  [
    "[{ id: a, run: grow }, { id: b, run: grow, with: { names: { $from: a.label } } }]",
    "{}",
    "",
  ],
  [
    "[{ id: a, run: read-any, with: { json: 1 } }, { id: b, run: grow, with: { names: { $from: a } } }]",
    "{}",
    "",
  ],
  [
    "[{ id: a, run: grow }, { id: b, run: grow, with: { size: { wide: { $from: a.label } } } }]",
    "{}",
    'steps[1].with.size: "high" is or can be missing',
  ],
  [
    "[{ id: a, run: grow }, { id: b, run: grow, with: { size: { wide: { $from: a.label }, high: { id: 1 }, deep: 1 } } }]",
    "{}",
    'steps[1].with.size: there is no field "deep"',
  ],
  [
    matching("{ up: yes }"),
    "{}",
    'steps[1].cases[0].matches: "up": true or false is never "yes"',
  ],
  [
    matching("{ pu: true }"),
    "{}",
    'steps[1].cases[0].matches: there is no field "pu"',
  ],
  [
    matching("{ delay: { $less: 1 } }"),
    "{}",
    "Suco does not know $less, only $in",
  ],
  [matching("{ delay: { $lt: [1] } }"), "{}", "$lt needs a number or a text"],
  [matching("{ delay: { $lt: a } }"), "{}", 'a number is never "a"'],
  [matching("{ delay: { $in: [] } }"), "{}", "$in needs a list"],
  [matching("{ delay: { $exists: 1 } }"), "{}", "$exists needs true or false"],
  [matching("{ $lt: 1, delay: 1 }"), "{}", "$lt cannot be beside a field"],
  // The list can be the same, though each type is wider than the other in one field.
  [
    inCase("a.tree.under", "[{ name: { $from: b.value.x }, under: [] }]"),
    "{}",
    "",
  ],
  [inCase("a.tree", "{ $from: c.tree }"), "{}", ""],
  [inCase("a.tree.under", "[]"), "{}", ""],
  // The note can be a number here, and missing there, so they are equal without it.
  [inCase("b", "{ $from: input.odd }"), "{}", ""],
  [
    inCase("a.sizes", "[1]"),
    "{}",
    "steps[4].cases[0].matches: it is never like this: 1 is not a text",
  ],
  [
    inCase("a.tree.under", "[{ name: 1, under: [] }]"),
    "{}",
    'steps[4].cases[0].matches: it is never like this: "name": 1 is not a text',
  ],
  [
    inCase("a.tree.under", "[{ name: a }]"),
    "{}",
    'steps[4].cases[0].matches: it is never like this: "under" is or can be missing',
  ],
  // Each item has its place.
  [
    inCase("a.sizes", "[a, 1]"),
    "{}",
    "steps[4].cases[0].matches: it is never like this: 1 is not a text",
  ],
  [inCase("a.sizes", "[a, b]"), "{}", ""],
  [
    inCase("a.pair", "[a]"),
    "{}",
    "steps[4].cases[0].matches: it is never like this: an item of a list is never in this place",
  ],
  [inCase("a.pair", "[a, 1]"), "{}", ""],
  [inCase("a.ending", "[1]"), "{}", ""],
  [inCase("a.ending", "[a, 1]"), "{}", ""],
  // A list of texts and one of numbers can both be empty.
  [inCase("a.sizes", "{ $from: a.numbers }"), "{}", ""],
  // The label has no number, also if Suco compares it with the same type for the second time.
  [
    "[{ id: a, run: grow }, { id: b, match: { $from: a.label }, cases: [{ matches: { id: a }, output: { wide: { $from: a.label }, high: { $from: a.label } } }], else: skip }, { id: m, match: { $from: a.size }, cases: [{ matches: { $from: b }, output: yes }], else: skip }]",
    "{}",
    'steps[2].cases[0].matches: it is never like this: "high": "id": a text is not a number',
  ],
  // In a path, this is the field b of a.
  [
    inCase("input.odd", '{ "a.b": c }', "input.odd.a.b"),
    "{}",
    "steps[4].cases[0].output.text.$text[0]: it can be missing",
  ],
  // The error inside is another one, and has no team.
  [
    `[{ id: r, run: report, with: { team: ENG, title: a }, catch: { Unavailable: { output: no }, Denied: { steps: [
      { id: m, match: { $from: error }, cases: [{ matches: { team: ENG }, steps: [
        { id: p, run: ping, with: { host: a }, catch: { Unavailable: { output: { $from: error.team } } } }
      ] }], else: skip }] } } }]`,
    "{}",
    'steps[0].catch.Denied.steps[0].cases[0].steps[0].catch.Unavailable.output: an object has no field "team"',
  ],
  // In a case, all that it asks for is there.
  ...[
    ["look", "{ problem: { $exists: true } }"],
    ["look", "{ problem: refused, certificate: null }"],
    ["look", "{ problem: { $in: [a, b] } }"],
    ["look", "{ problem: { $gt: a, $not: b } }"],
    ["look.problem", "{ $from: b.value }"],
  ].map(
    ([from = "", matches = ""]) =>
      [inCase(from, matches, "look.problem"), "{}", ""] as const,
  ),
  [
    inCase(
      "look",
      "{ certificate: { days: { $lt: 14 } } }",
      "look.certificate.days",
    ),
    "{}",
    "",
  ],
  [
    "[{ id: look, run: look }, { id: m, match: { $from: look }, cases: [{ matches: { page: { title: a } }, steps: [{ id: b, run: read-any, with: { json: { $from: look.page } } }] }], else: skip }]",
    "{}",
    "",
  ],
  // The answer of a case keeps this.
  [
    "[{ id: look, run: look }, { id: m, match: { $from: look.problem }, cases: [{ matches: a, output: { is: { $from: look.problem } } }], else: { output: { is: b } } }, { id: d, run: ping, with: { host: { $from: m.is } } }]",
    "{}",
    "",
  ],
  ...[
    "{ problem: { $exists: false } }",
    "{ problem: { $not: a } }",
    "{ problem: { $in: [a, { $exists: false }] } }",
    "{ certificate: { days: { $lt: 14 } } }",
  ].map(
    (matches) =>
      [
        inCase("look", matches, "look.problem"),
        "{}",
        "steps[4].cases[0].output.text.$text[0]: it can be missing",
      ] as const,
  ),
])("Suco refuses %s with %s", (steps, output, problem) =>
  Effect.gen(function* () {
    const problems = yield* made(flowOf(steps, output)).pipe(
      Effect.as([]),
      Effect.catchTag("WorkflowInvalid", (error) =>
        Effect.succeed(error.problems),
      ),
    );
    if (problem === "") {
      expect(problems).toEqual([]);
    } else {
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(problem);
    }
  }).pipe(Effect.runPromise),
);

test("a mistake in a case names only the steps before it", () =>
  Effect.gen(function* () {
    const steps = inCase("look", "{ problem: a }", "nope");
    const { problems } = yield* Effect.flip(made(flowOf(steps)));
    expect(problems).toEqual([
      'steps[4].cases[0].output.text.$text[0]: there is no "nope" before this, only input, a, b, c, look',
    ]);
  }).pipe(Effect.runPromise));

test("a case can use what it asks for", () =>
  Effect.gen(function* () {
    const text = `
description: a
input: { days: { type: integer } }
steps:
  - { id: site, run: look, with: { days: { $from: input.days } } }
  - id: problem
    match: { $from: site }
    cases:
      - matches: { certificate: { days: { $lt: 14 } } }
        output: { $text: ["ends in ", { $from: site.certificate.days }, " days"] }
    else: { output: good }
output: { problem: { $from: problem } }`;
    expect(yield* run(text, { days: 3 })).toEqual({
      problem: "ends in 3 days",
    });
    expect(yield* run(text, { days: 30 })).toEqual({ problem: "good" });
  }).pipe(Effect.runPromise));

test.each([
  ["{ up: true }", true],
  ["{ up: false }", false],
  ["{ up: { $not: false }, delay: 5 }", true],
  ["{ host: { $from: input.host } }", true],
  ['{ host: { $text: ["sh", "op"] } }', true],
  ["{ host: { $in: [a, { $from: input.host }] } }", true],
  ["{ host: { $in: [a, b] } }", false],
  ["{ delay: { $gte: 5, $lt: 6 } }", true],
  ["{ delay: { $gt: 5 } }", false],
  ["{ delay: { $lt: 5 } }", false],
  ["{ delay: { $lte: 4 } }", false],
  ["{ host: { $gt: a, $lt: z } }", true],
  ["{ host: { $exists: true } }", true],
  ["{ host: { $exists: false } }", false],
  ["{ delay: { $gt: { $from: input.count } } }", true],
])("the condition %s is %p", (matches, expected) =>
  run(flowOf(matching(matches), "{ is: { $from: m } }"), {
    host: "shop",
    hosts: [],
  }).pipe(
    Effect.map((output) => {
      expect(output).toEqual({ is: expected ? "yes" : "no" });
    }),
    Effect.runPromise,
  ),
);

test("a value from outside is never read as a part of the file", () =>
  Effect.gen(function* () {
    const tricky = { $from: "input.host", $$b: ["{{x}}", { $text: ["a"] }] };
    const text = `
description: Test.
input:
  any: { type: object }
  host: { type: string, default: unseen }
steps:
  - { id: read, run: read-any, with: { json: { $from: input.any } } }
  - { id: data, run: read-any, with: { json: { $$from: a, b: [1, null, true] } } }
  - id: list
    each: { $from: read.value.list }
    as: one
    output: { $from: one }
output:
  value: { $from: read.value }
  data: { $from: data.value }
  list: { $from: list }
`;
    const any = { ...tricky, list: [1, "a"] };
    expect(yield* run(text, { any })).toEqual({
      value: any,
      data: { $from: "a", b: [1, null, true] },
      list: [1, "a"],
    });
    // What Suco does not know before can be missing in the output, and nowhere else.
    const read = "{ id: read, run: read-any, with: { json: { a: 1 } } }";
    const inOutput =
      "{ x: { $from: read.value.x }, a: { $from: read.value.a } }";
    const texts =
      "{ t: { $text: [{ $from: read.value }] }, l: [{ $from: read.value.x }] }";
    const inText =
      "{ id: b, run: ping, with: { host: { $text: [{ $from: read.value.x }] } } }";
    expect(yield* run(flowOf(`[${read}]`, inOutput), given)).toEqual({ a: 1 });
    expect(yield* run(flowOf(`[${read}]`, texts), given)).toEqual({});
    expect(yield* run(flowOf(`[${read}, ${inText}]`), given)).toMatchObject({
      _tag: "StepRefused",
      step: "b",
    });
    // Each object has this, and nobody gave it.
    const own = "{ x: { $from: read.value.constructor } }";
    expect(yield* run(flowOf(`[${read}]`, own), given)).toEqual({});
    // Nobody knew before that this is no list.
    expect(yield* run(text, { any: { list: 5 } })).toEqual({
      _tag: "StepRefused",
      step: "list",
      reason: "each needs a list",
    });
  }).pipe(Effect.runPromise));

test("what writes comes to its end if a step beside it fails", () =>
  Effect.gen(function* () {
    const log = yield* Ref.make<ReadonlyArray<string>>([]);
    const slow = (name: string, effect: "reads" | "writes") => {
      class Slow extends Ability(name, {
        description: "Takes its time.",
        effect,
        input: { id: Schema.Int },
        output: {},
        errors: [Denied],
      }) {}
      return Slow.implement(
        Effect.succeed(({ id }) =>
          id === 0
            ? Effect.sleep("20 millis").pipe(
                Effect.andThen(Denied.make({ team: "x" })),
              )
            : Effect.sleep("60 millis").pipe(
                Effect.andThen(
                  Ref.update(log, (all) => [...all, `${name}${id}`]),
                ),
                Effect.as({}),
              ),
        ),
      );
    };
    const abilities = [slow("read", "reads"), slow("write", "writes")];
    const text = (name: string) => `
description: Test.
steps:
  - id: all
    each: [0, 1, 2, 3]
    as: one
    atOnce: 2
    steps: [{ id: a, run: ${name}, with: { id: { $from: one } } }]
output: {}
`;
    for (const name of ["read", "write"]) {
      expect(yield* run(text(name), {}, abilities)).toMatchObject({
        _tag: "Denied",
      });
    }
    yield* Effect.sleep("150 millis");
    // The second was on its way. The third and the fourth never started.
    expect(yield* Ref.get(log)).toEqual(["write1"]);
  }).pipe(Effect.runPromise));

test("a workflow uses a workflow, and the text of the file must be right", () =>
  Effect.gen(function* () {
    const inner = yield* readWorkflow(DOWN_HOSTS, "yaml").pipe(
      Effect.flatMap((file) => workflowAbility("down-hosts", file, ABILITIES)),
    );
    const outer = `{
  // Comments and a last comma are good.
  "description": "Test.",
  "input": { "host": { "type": "string" } },
  "steps": [{ "id": "down", "run": "down-hosts", "with": { "team": "OPS", "hosts": [{ "$from": "input.host" }] } }],
  "output": { "$from": "down" },
}`;
    const file = yield* readWorkflow(outer, "jsonc");
    const flow = yield* workflowAbility("flow", file, [...ABILITIES, inner]);
    expect(flow.contract).toMatchObject({ effect: "writes" });
    const { invoke } = yield* Catalogue.use(({ get }) => get("flow")).pipe(
      Effect.provide(
        Catalogue.layer([...ABILITIES, inner, flow]).pipe(
          Layer.provide(RunLog.layerNoop),
        ),
      ),
    );
    expect(yield* invoke({ host: "down" })).toEqual({
      down: [{ host: "down", issue: "OPS-1" }],
    });

    const typedInput = `
description: Test.
input:
  at: { type: object, properties: { x: { type: integer }, y: { type: integer } }, required: [x], default: { x: 1 } }
steps: [{ id: a, run: read-any, with: { json: { $from: input.at } } }]
output: { at: { $from: a.value } }
`;
    expect(yield* run(typedInput)).toEqual({ at: { x: 1 } });
    expect(yield* run(typedInput, { at: { x: 2, y: 3 } })).toEqual({
      at: { x: 2, y: 3 },
    });
    expect(
      yield* Effect.flip(run(typedInput, { at: { x: 2, z: 3 } })),
    ).toMatchObject({ _tag: "InvalidAbilityInput" });
    const badDefault = yield* Effect.flip(
      made(
        "description: a\ninput: { a: { type: integer, default: x }, b: { type: string, pattern: '(' } }\nsteps: [{ id: a, run: ping, with: { host: a } }]\noutput: {}",
      ),
    );
    expect(badDefault.problems).toHaveLength(2);
    expect(Option.fromNullishOr(badDefault.problems[0]).toString()).toContain(
      "input.a.default",
    );
  }).pipe(Effect.runPromise));

test("two errors of one name need a catch", () =>
  Effect.gen(function* () {
    class Other extends Schema.TaggedError<Other>()("Denied", {
      code: Schema.Int,
    }) {}
    class Refuse extends Ability("refuse", {
      description: "Always fails.",
      effect: "reads",
      input: {},
      output: {},
      errors: [Other],
    }) {}
    const abilities = [
      Refuse.implement(Effect.succeed(() => Other.make({ code: 42 }))),
      ReportImplementation,
    ];
    const text = (caught: string) => `
description: Test.
steps:
  - { id: a, run: refuse, catch: ${caught} }
  - { id: b, run: report, with: { team: ENG, title: a secret } }
output: { code: { $from: a.code } }
`;
    const code = "{ Denied: { output: { code: { $from: error.code } } } }";
    const refused = yield* Effect.flip(made(text("{}"), abilities));
    expect(refused.problems).toContain(
      "steps[1]: an earlier step has another error with the name Denied, so catch one of them",
    );
    expect(yield* run(text(code), {}, abilities)).toEqual({
      _tag: "Denied",
      team: "ENG",
    });
  }).pipe(Effect.runPromise));

test("a step that hangs can be stopped, and each step has its place in the trace", () =>
  Effect.gen(function* () {
    class Hang extends Ability("hang", {
      description: "Never ends.",
      effect: "writes",
      input: {},
      output: {},
    }) {}
    const HangImplementation = Hang.implement(
      Effect.succeed(() => Effect.never),
    );
    const stopped = yield* run(flowOf("[{ id: a, run: hang }]"), given, [
      HangImplementation,
    ]).pipe(Effect.timeoutOption("50 millis"));
    expect(Option.isNone(stopped)).toBe(true);

    const places: Array<unknown> = [];
    const native = yield* Effect.tracer;
    const tracer = Tracer.make({
      span: (options) => {
        const made = native.span(options);
        const end = made.end.bind(made);
        made.end = (time, exit) => {
          if (made.name.startsWith("execute_tool")) {
            places.push(made.attributes.get("suco.step"));
          }
          end(time, exit);
        };
        return made;
      },
    });
    yield* run(DOWN_HOSTS, { team: "ENG", hosts: ["shop", "down"] }).pipe(
      Effect.withTracer(tracer),
    );
    expect(places).toEqual([
      "checks[0]/ping",
      "checks[1]/ping",
      "checks[1]/report/ensure",
      undefined,
    ]);
  }).pipe(Effect.runPromise));

test("a hidden secret breaks no rule in a workflow", () =>
  Effect.gen(function* () {
    const Email = Schema.String.check(Schema.isPattern(/^[a-z]+@shop$/u));
    class NotInvited extends Schema.TaggedError<NotInvited>()("NotInvited", {
      email: Email,
    }) {}
    class Invite extends Ability("invite", {
      description: "Invite the person of a secret.",
      effect: "writes",
      input: { fail: Schema.Boolean },
      output: { email: Email },
      errors: [SecretMissing, NotInvited],
      secrets: { INVITE_NAME: "the name of a person" },
    }) {}
    const InviteImplementation = Invite.implement(
      Effect.succeed(
        Effect.fnUntraced(function* ({ fail }, { secrets }) {
          const name = yield* secrets.INVITE_NAME;
          const email = `${Redacted.value(name)}@shop`;
          return fail ? yield* NotInvited.make({ email }) : { email };
        }),
      ),
    );
    const text = `
description: Test.
input: { fail: { type: boolean } }
steps: [{ id: a, run: invite, with: { fail: { $from: input.fail } } }]
output: { $from: a }
`;
    const email = "<redacted>@shop";
    const env = { INVITE_NAME: "somebody" };
    const invite = (fail: boolean) =>
      run(text, { fail }, [InviteImplementation]).pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
      );
    expect(yield* invite(false)).toEqual({ email });
    expect(yield* invite(true)).toEqual({ _tag: "NotInvited", email });
  }).pipe(Effect.runPromise));

test("Suco knows each ability that a workflow can call", () =>
  Effect.gen(function* () {
    const text = `
description: Test.
steps:
  - id: a
    each: []
    as: one
    steps:
      - { id: b, run: in-each, catch: { Oops: { steps: [{ id: c, run: in-catch }] } } }
  - id: d
    match: 1
    cases: [{ matches: 1, steps: [{ id: e, run: in-case }] }]
    else: { steps: [{ id: f, run: in-else }, { id: g, run: in-each }] }
  - { id: h, match: 1, cases: [{ matches: 1 }], else: skip }
output: {}
`;
    expect(abilitiesIn(yield* readWorkflow(text, "yaml"))).toEqual([
      "in-each",
      "in-catch",
      "in-case",
      "in-else",
    ]);
  }).pipe(Effect.runPromise));

test.each<readonly [string, ReadonlyArray<string>]>([
  // Two models forgot this one, and got 74 lines about all that is not wrong.
  [
    "[{ id: a, each: [1], as: x, steps: [{ id: m, match: 1, cases: [{ matches: 1, output: 1 }] }], output: 1 }]",
    ["steps[0].steps[0].else: this is missing"],
  ],
  [
    "[{ id: a, run: ping, wiht: {} }]",
    ["steps[0].wiht: Suco does not know this here"],
  ],
  [
    "[{ id: a, run: ping }, { id: b, each: [1] }, { id: c }, 5]",
    [
      "steps[1].as: this is missing",
      "steps[2]: a step has one of run, each, match, fail",
      "steps[3]: Expected object",
    ],
  ],
  [
    "[{ id: a, run: ping, catch: { Unavailable: { steps: [{ id: b, rnu: ping }] } } }]",
    [
      "steps[0].catch.Unavailable.steps[0]: a step has one of run, each, match, fail",
    ],
  ],
  [
    "[{ id: m, match: 1, cases: [{ matches: 1 }], else: { step: [] } }]",
    ["steps[0].else.step: Suco does not know this here"],
  ],
  [
    "[{ id: m, match: 1, cases: [{ matches: 1 }], else: nothing }]",
    ['steps[0].else: Expected "skip" | object'],
  ],
  [
    "[{ id: a.b, run: ping }]",
    ["steps[0].id: Expected letters, digits, - or _"],
  ],
  ["[{ id: a, run: 5 }]", ["steps[0].run: Expected string"]],
  // Suco cannot know which of the two is meant.
  [
    "[{ id: a, run: ping, each: [1], as: x, steps: [{ id: b }] }]",
    [
      "steps[0].each: Suco does not know this here",
      "steps[0].as: Suco does not know this here",
      "steps[0].steps: Suco does not know this here",
      "steps[0].run: Suco does not know this here",
      "steps[0].steps[0]: a step has one of run, each, match, fail",
    ],
  ],
  ["[]", ["steps[0]: this is missing"]],
])("Suco says only what is wrong in %s", (steps, expected) =>
  Effect.gen(function* () {
    const { problems } = yield* Effect.flip(
      readWorkflow(flowOf(steps), "yaml"),
    );
    expect(problems.join("\n")).toBe(expected.join("\n"));
  }).pipe(Effect.runPromise),
);

test.each([
  ["keepResults: 2", ["b", "c"]],
  ["", []],
])("with %p, a workflow keeps the results of %p", (line, expected) =>
  Effect.gen(function* () {
    const flow = yield* made(
      `${line}\n${flowOf("[{ id: a, run: ping, with: { host: { $from: input.host } } }]", "{ up: { $from: a.up } }")}`,
    );
    const { invoke, results } = yield* Catalogue.use(({ get }) =>
      get("flow"),
    ).pipe(
      Effect.provide(
        Catalogue.layer([...ABILITIES, flow]).pipe(
          Layer.provide([RunLog.layerNoop, memoryStatesLayer]),
        ),
      ),
    );
    for (const host of ["a", "b", "broken", "c"]) {
      yield* invoke({ host, hosts: [] }).pipe(Effect.ignore);
    }
    // The one that fails has no result.
    expect(yield* results.stored).toMatchObject(
      expected.map((host) => ({ input: { host }, output: { up: true } })),
    );
  }).pipe(Effect.runPromise),
);

test("Suco says what is wrong with a file that has no steps yet", () =>
  Effect.gen(function* () {
    for (const [text, expected] of [
      ["a: 1\na: 2", /^Duplicate key 'a' at line 2$/u],
      ["", /^Expected object$/u],
      [
        "description: a\ninput: { a: { type: strin } }\noutput: {}",
        /^input\.a\.type: Expected "array" \| .*\nsteps: this is missing$/u,
      ],
      ...["0", "1.5", "all"].map(
        (many) =>
          [
            `keepResults: ${many}\n${flowOf("[{ id: a, run: ping }]")}`,
            /^keepResults: Expected [^\n]*$/u,
          ] as const,
      ),
    ] as const) {
      const { problems } = yield* Effect.flip(readWorkflow(text, "yaml"));
      expect(problems.join("\n")).toMatch(expected);
    }
  }).pipe(Effect.runPromise));

/** `report` gives an optional field with it, and `denied` is only in the other case. */
const EITHER = `
description: Test.
input: { hosts: { type: array, items: { type: string } } }
steps:
  - id: all
    each: { $from: input.hosts }
    as: host
    steps:
      - { id: ping, run: ping, with: { host: { $from: host } } }
      - { id: read, run: read-any, with: { json: 1 } }
      - id: one
        match: { $from: ping.up }
        cases:
          - matches: true
            output: { host: { $from: host }, note: { $from: read.note } }
        else: { output: { host: { $from: host }, denied: true, more: [{ a: 1 }, { b: 2 }] } }
    output: { of: { $from: one } }
output:
  all: { $from: all }
  mixed: [{ a: 1 }, { a: 1, b: { c: 1 } }, 5, [{ d: 1 }, { e: 1 }]]
`;

test("no field of an output is lost, also if another case has other fields", () =>
  Effect.gen(function* () {
    const input = { hosts: ["shop", "down"] };
    const expected = {
      all: [
        { of: { host: "shop" } },
        { of: { host: "down", denied: true, more: [{ a: 1 }, { b: 2 }] } },
      ],
      mixed: [{ a: 1 }, { a: 1, b: { c: 1 } }, 5, [{ d: 1 }, { e: 1 }]],
    };
    expect(yield* run(EITHER, input)).toEqual(expected);
    const inner = yield* workflowAbility(
      "inner",
      yield* readWorkflow(EITHER, "yaml"),
      ABILITIES,
    );
    const outer = `
description: Test.
input: { hosts: { type: array, items: { type: string } } }
steps: [{ id: a, run: inner, with: { hosts: { $from: input.hosts } } }]
output: { $from: a }
`;
    expect(yield* run(outer, input, [...ABILITIES, inner])).toEqual(expected);
  }).pipe(Effect.runPromise));

test("what an ability says about a choice stays as it is in another workflow", () =>
  Effect.gen(function* () {
    const Problem = Schema.Union([
      Schema.Struct({
        service: Schema.String,
        ticket: Schema.optionalKey(Schema.String),
      }),
      Schema.Struct({ service: Schema.String, denied: Schema.Literal(true) }),
    ]).annotate({ description: "One of two" });
    const denied = { service: "s", denied: true } as const;
    class Refused extends Schema.TaggedError<Refused>()("Refused", {
      problem: Problem,
    }) {}
    class Give extends Ability("give", {
      description: "Give a problem.",
      effect: "reads",
      input: {},
      output: { problem: Problem },
    }) {}
    class Refuse extends Ability("refuse", {
      description: "Refuse a problem.",
      effect: "reads",
      input: { problem: Problem },
      output: {},
      errors: [Refused],
    }) {}
    const given = [
      Give.implement(Effect.succeed(() => Effect.succeed({ problem: denied }))),
      Refuse.implement(
        Effect.succeed(({ problem }) =>
          // Without this, Effect loses the field when it makes the error.
          Effect.fail(
            Refused.make(
              { problem },
              { parseOptions: { onExcessProperty: "error" } },
            ),
          ),
        ),
      ),
    ];
    const inner = yield* workflowAbility(
      "inner",
      yield* readWorkflow(
        "description: a\nsteps: [{ id: g, run: give }]\noutput: { problem: { $from: g.problem } }",
        "yaml",
      ),
      given,
    );
    const jsonOf = (schema: Schema.Top) =>
      Schema.toJsonSchemaDocument(schema).schema;
    expect(jsonOf(inner.contract.output)).toEqual(jsonOf(Give.contract.output));
    const refusing = yield* workflowAbility(
      "refusing",
      yield* readWorkflow(
        "description: a\nsteps: [{ id: i, run: inner }, { id: r, run: refuse, with: { problem: { $from: i.problem } } }]\noutput: {}",
        "yaml",
      ),
      [...given, inner],
    );
    const caught = `
description: Test.
steps: [{ id: a, run: refusing, catch: { Refused: { output: { $from: error.problem } } } }]
output: { got: { $from: a } }
`;
    expect(yield* run(caught, {}, [...given, inner, refusing])).toEqual({
      got: denied,
    });
  }).pipe(Effect.runPromise));

test.each<readonly [Schema.Json, Schema.Json]>([
  [{ a: 1 }, { a: 1, b: 2 }],
  [{}, { a: 1 }],
  [[{ a: 1 }], [{ a: 1, b: 2 }]],
  [{ a: [{ b: 1 }] }, { a: [{ b: 1, c: 1 }] }],
  [[[{ a: 1 }]], [[{ a: 1, b: 1 }], 5]],
  [{ a: { b: null } }, { a: { b: null, c: [] } }],
  [
    { kind: "x", a: 1 },
    { kind: "y", a: { b: 1 } },
  ],
])("a case gives all of its output, %j or %j", (one, other) =>
  Effect.gen(function* () {
    // Effect takes the first that fits, so the order matters.
    for (const [first, second] of [
      [one, other],
      [other, one],
    ] as const) {
      const text = (host: string) =>
        run(
          flowOf(
            `[${PING}, { id: m, match: { $from: ping.up }, cases: [{ matches: true, output: ${encodeJson(first)} }], else: { output: ${encodeJson(second)} } }]`,
            "{ got: { $from: m } }",
          ),
          { host, hosts: [] },
        );
      expect(yield* text("shop")).toEqual({ got: first });
      expect(yield* text("down")).toEqual({ got: second });
    }
  }).pipe(Effect.runPromise),
);
