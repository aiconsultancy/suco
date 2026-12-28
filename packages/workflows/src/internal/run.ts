import { Effect, Option, Predicate, Ref, Schedule, Schema } from "effect";
import { type AbilityContract, type BoundAbility, checkedBefore } from "suco";
import { StepRefused, WorkflowFailed } from "../errors.ts";
import type { Block, Each, Fail, Match, Run, Step } from "../schemas.ts";
import { holds } from "./conditions.ts";
import { isList, type Known, valueOf } from "./values.ts";

/** An error that an ability declares. */
type Failure = AbilityContract["errors"][number]["Type"];
type Output = Effect.Effect<
  Option.Option<Schema.Json>,
  Failure | StepRefused | WorkflowFailed
>;
const textOf = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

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
    if (until === undefined) {
      const mustEnd = isBesideOthers && contract.effect !== "reads";
      return yield* recover(mustEnd ? Effect.uninterruptible(call) : call);
    }
    // What the ability itself said, also an error that the step catches. Its secrets are hidden.
    const last = yield* Ref.make("gave no answer");
    const note = (said: Schema.Json) =>
      textOf(said).pipe(
        Effect.orDie,
        Effect.flatMap((text) =>
          Ref.set(last, `still says ${text.slice(0, 2000)}`),
        ),
      );
    const { matches, seconds, every = 5 } = until;
    return yield* call.pipe(
      Effect.tap(note),
      Effect.tapErrorTag("AbilityFailed", ({ error }) => note(error)),
      recover,
      Effect.repeat({
        until: (output) => holds(output, matches, known),
        schedule: Schedule.spaced(`${every} seconds`),
      }),
      Effect.timeoutOrElse({
        duration: `${seconds} seconds`,
        orElse: () =>
          Ref.get(last).pipe(
            Effect.flatMap((said) =>
              StepRefused.make({
                step,
                reason: `After ${seconds} seconds, ${run} ${said}`,
              }),
            ),
          ),
      }),
    );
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

  const failWith = ({ id, fail }: Fail, known: Known, path: string): Output => {
    const step = path + id;
    const reason = Option.getOrNull(valueOf(fail, known));
    return typeof reason === "string"
      ? WorkflowFailed.make({ step, reason })
      : StepRefused.make({ step, reason: "fail needs a text" });
  };

  const runStep = (step: Step, known: Known, path: string): Output => {
    if ("run" in step) {
      return runAbility(step, known, path);
    }
    if ("fail" in step) {
      return failWith(step, known, path);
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
