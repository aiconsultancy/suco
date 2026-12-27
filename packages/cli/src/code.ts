import { Effect, Schema } from "effect";
import type { Diagnostic } from "psychoscript/effect";
import { Catalogue, type CatalogueContract } from "suco/catalogue";
import { RunLog } from "suco/runs";
import { contractOf, summaryOf } from "./describe.ts";

/** How long a program can run while nothing else runs. This stops endless loops. */
const OWN_SECONDS = 5;
const TOTAL_SECONDS = 3600;
const LIMITS = {
  timeoutMs: TOTAL_SECONDS * 1000,
  maxOutputBytes: 1_000_000,
  // Many programs in Rust refuse a JSON with 128 levels, and the message around a value has some of them.
  maxValueDepth: 100,
};
const SleepSeconds = Schema.Finite.check(
  Schema.isBetween({ minimum: 1, maximum: TOTAL_SECONDS }),
);

export class CodeFailed extends Schema.TaggedError<CodeFailed>()("CodeFailed", {
  kind: Schema.String,
  message: Schema.String,
  line: Schema.NullOr(Schema.Number),
  suggestions: Schema.String.pipe(Schema.Array, Schema.optionalKey),
}) {}

const codeFailure = ({ kind, message, location, suggestions }: Diagnostic) =>
  CodeFailed.make({
    kind,
    message: message.slice(0, LIMITS.maxOutputBytes),
    line: location?.line ?? null,
    ...(suggestions && { suggestions }),
  });

const execute = Effect.fnUntraced(function* (
  catalogue: CatalogueContract,
  program: string,
) {
  const { Host, Runtime } = yield* Effect.promise(
    () => import("psychoscript/effect"),
  );
  const byName = new Map(catalogue.abilities.map((a) => [a.contract.name, a]));
  const names = [...byName.keys()];
  let running = 0;
  const outsideProgram = <A, E>(work: Effect.Effect<A, E>) =>
    Effect.suspend(() => {
      running++;
      return work;
    }).pipe(Effect.ensuring(Effect.sync(() => running--)));
  const sleep = Host.fn(
    ([seconds]: readonly unknown[]) =>
      Schema.is(SleepSeconds)(seconds)
        ? outsideProgram(Effect.sleep(`${seconds} seconds`))
        : Effect.fail(
            Host.fail(
              "InvalidSleep",
              `Give sleep a number from 1 to ${TOTAL_SECONDS} seconds.`,
            ),
          ),
    { type: "async" },
  );
  const tools = Host.namespace({
    keys: (path) => (path.length === 0 ? names : []),
    resolve: (path) => {
      const name = path.join(".");
      const found = byName.get(name);
      if (!found) {
        return Host.missing(`No ability ${name}`, names, "AbilityNotFound");
      }
      if (found.contract.effect === "destroys") {
        return Host.missing(
          `Call ${name} as its own tool so the user can approve it.`,
          [],
          "DestructiveAbility",
        );
      }
      const call = ([input]: readonly unknown[]) =>
        outsideProgram(found.invoke(input)).pipe(
          Effect.mapError((e) =>
            e._tag === "AbilityFailed"
              ? e.error
              : { _tag: e._tag, ability: name, issue: e.issue },
          ),
        );
      return Host.fn(call, { type: "async" });
    },
  });
  const search = Host.fn(([query]: readonly unknown[]) => {
    if (!Schema.is(Schema.String)(query)) {
      return Effect.fail(Host.fail("InvalidQuery", 'Use search("words")'));
    }
    const describe = query.trim() ? contractOf : summaryOf;
    return catalogue.search(query).map(({ contract }) => describe(contract));
  });
  const endless = Effect.gen(function* () {
    for (let own = 0; own < OWN_SECONDS; own += running === 0 ? 1 : 0) {
      yield* Effect.sleep("1 second");
    }
    return yield* codeFailure({
      kind: "TimeoutExceeded",
      message: `The program ran for ${OWN_SECONDS} seconds without calling an ability or sleeping.`,
    });
  });
  // The start is over, and a program can have much work. See `plugins/build.ts`.
  Bun.unsafe.setJITPolicy(1);
  const result = yield* Runtime.make({
    limits: LIMITS,
    globals: () => ({ tools, search, sleep }),
  })
    .execute(program)
    .pipe(Effect.raceFirst(endless));
  if (!result.ok) {
    return yield* codeFailure(result.error);
  }
  if (result.truncated) {
    return yield* codeFailure({
      kind: "OutputLimit",
      message: `Output exceeds ${LIMITS.maxOutputBytes} bytes.`,
    });
  }
  return { value: result.value, ...(result.logs && { logs: result.logs }) };
});

export const makeCode = Effect.gen(function* () {
  const log = yield* RunLog;
  const catalogue = yield* Catalogue;
  return (program: string) =>
    log.record("code", execute(catalogue, program)).pipe(
      // The spans of its abilities are below this one, so a program is one trace.
      Effect.withSpan("execute_tool code", {
        attributes: {
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": "code",
        },
      }),
    );
});
