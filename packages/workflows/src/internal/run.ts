import {
  Duration,
  Effect,
  Option,
  Predicate,
  Ref,
  Schedule,
  Schema,
} from "effect";
import { type AbilityContract, type BoundAbility, checkedBefore } from "suco";
import { StepRefused } from "../errors.ts";
import type { Block, Each, Match, Run, Step, Until } from "../schemas.ts";
import { holds } from "./conditions.ts";
import { isList, type Known, valueOf } from "./values.ts";

/** An error that an ability declares. */
type Failure = AbilityContract["errors"][number]["Type"];
type Output = Effect.Effect<Option.Option<Schema.Json>, Failure | StepRefused>;
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

/** The abilities that a workflow uses, by the names in its file. */
export type Abilities = ReadonlyMap<
  string,
  Pick<BoundAbility, "contract" | "invoke">
>;

/**
 * Fail with the same error as the ability. Its secrets are hidden, which can break a rule of a
 * field.
 */
const failAs = ({ errors }: AbilityContract, json: Schema.Json) =>
  Schema.decodeEffect(checkedBefore(Schema.Union(errors)))(json).pipe(
    Effect.orDie,
    Effect.flatMap(Effect.fail),
  );

const blockFor = (error: Schema.Json, caught: Run["catch"] = {}) =>
  Predicate.hasProperty(error, "_tag") &&
  typeof error._tag === "string" &&
  Object.hasOwn(caught, error._tag)
    ? caught[error._tag]
    : undefined;

const runUntil = Effect.fnUntraced(function* (
  { matches, seconds, every = 5 }: Until,
  known: Known,
  step: string,
  run: string,
  repeat: (noteAnswer: (answer: Schema.Json) => Effect.Effect<void>) => Output,
) {
  const last = yield* Ref.make(Option.none<Schema.Json>());
  const result = yield* repeat((answer) =>
    Ref.set(last, Option.some(answer)),
  ).pipe(
    Effect.repeat({
      schedule: Schedule.spaced(Duration.seconds(every)),
      until: (answer) => holds(answer, matches, known),
    }),
    Effect.timeoutOption(Duration.seconds(seconds)),
  );
  if (Option.isSome(result)) {
    return result.value;
  }
  const answer = yield* Ref.get(last);
  const tail = Option.isSome(answer)
    ? `still says ${(yield* encodeJson(answer.value).pipe(Effect.orDie)).slice(0, 2000)}`
    : "gave no answer";
  return yield* StepRefused.make({
    step,
    reason: `After ${seconds} seconds, ${run} ${tail}`,
  });
});

/**
 * Make the function that does the steps of a checked workflow. If one of several steps at the same
 * time fails, Effect stops the others. With `isBesideOthers`, a step that writes still runs to its
 * end.
 */
export const makeRunBlock = (abilities: Abilities, isBesideOthers = false) => {
  /** All calls of abilities go through this. */
  const runAbility = Effect.fnUntraced(function* (
    { id, run, with: given = {}, catch: caught, until }: Run,
    known: Known,
    path: string,
  ) {
    const step = path + id;
    const { contract, invoke } = yield* Effect.fromNullishOr(
      abilities.get(run),
    ).pipe(
      // The check refuses a workflow with an ability that is not there.
      Effect.orDie,
    );
    const call = invoke(Option.getOrNull(valueOf(given, known))).pipe(
      Effect.annotateSpans({ "suco.step": step }),
    );
    const recover = (attempt: typeof call) =>
      attempt.pipe(
        Effect.asSome,
        Effect.catchTags({
          InvalidAbilityInput: ({ ability, issue }) =>
            StepRefused.make({ step, reason: `${ability}: ${issue}` }),
          AbilityFailed: ({ error }): Output => {
            const block = blockFor(error, caught);
            return block === undefined
              ? failAs(contract, error)
              : runBlock(block, { ...known, error }, `${step}/`);
          },
        }),
      );
    if (until !== undefined) {
      // Only the ability's own output has had its secrets hidden.
      return yield* runUntil(until, known, step, run, (noteAnswer) =>
        recover(call.pipe(Effect.tap(noteAnswer))),
      );
    }
    const mustEnd = isBesideOthers && contract.effect !== "reads";
    return yield* recover(mustEnd ? Effect.uninterruptible(call) : call);
  });

  const runEach = Effect.fnUntraced(function* (
    { id, each, as, atOnce = 1, ...block }: Each,
    known: Known,
    path: string,
  ) {
    const items = Option.getOrNull(valueOf(each, known));
    if (!isList(items)) {
      return yield* StepRefused.make({
        step: path + id,
        reason: "each needs a list",
      });
    }
    const runItem = atOnce > 1 ? makeRunBlock(abilities, true) : runBlock;
    const outputs = yield* Effect.forEach(
      items,
      (item, i) =>
        runItem(block, { ...known, [as]: item }, `${path}${id}[${i}]/`),
      { concurrency: atOnce },
    );
    return Option.some(outputs.flatMap(Option.toArray));
  });

  const runMatch = (
    { id, match, cases, else: other }: Match,
    known: Known,
    path: string,
  ): Output => {
    const it = valueOf(match, known);
    const block =
      cases.find(({ matches }) => holds(it, matches, known)) ??
      (other === "skip" ? {} : other);
    return runBlock(block, known, `${path}${id}/`);
  };

  const runStep = (step: Step, known: Known, path: string): Output => {
    if ("run" in step) {
      return runAbility(step, known, path);
    }
    return "each" in step
      ? runEach(step, known, path)
      : runMatch(step, known, path);
  };

  /** Do the steps in their order, and give the output, if the block has one. */
  const runBlock = (block: Block, start: Known, path: string): Output =>
    Effect.gen(function* () {
      const known = { ...start };
      for (const step of block.steps ?? []) {
        const output = yield* runStep(step, known, path);
        if (Option.isSome(output)) {
          known[step.id] = output.value;
        }
      }
      return Option.flatMap(Option.fromUndefinedOr(block.output), (output) =>
        valueOf(output, known),
      );
    });

  return runBlock;
};
