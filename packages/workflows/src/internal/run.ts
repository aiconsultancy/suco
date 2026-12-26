import { Effect, Option, Predicate, type Schema } from "effect";
import type { AbilityFailed, BoundAbility } from "suco";
import { StepRefused } from "../errors.ts";
import type { Block, Each, Match, Run, Step } from "../schemas.ts";
import { holds } from "./conditions.ts";
import { isList, type Known, valueOf } from "./values.ts";

type Output = Effect.Effect<
  Option.Option<Schema.Json>,
  AbilityFailed | StepRefused
>;

/** The abilities that a workflow uses, by the names in its file. */
export type Abilities = ReadonlyMap<
  string,
  Pick<BoundAbility, "contract" | "invoke">
>;

/** What does the steps of a workflow that Suco has checked. All calls go through `call`. */
export const makeRunBlock = (abilities: Abilities) => {
  const call = (name: string, input: Schema.Json, step: string) =>
    Effect.fromNullishOr(abilities.get(name)).pipe(
      // The check has refused a workflow without it.
      Effect.orDie,
      Effect.flatMap(({ contract, invoke }) =>
        contract.effect === "reads"
          ? invoke(input)
          : // If something else fails, what this does must not stay half done.
            Effect.uninterruptible(invoke(input)),
      ),
      Effect.catchTag("InvalidAbilityInput", ({ ability, issue }) =>
        StepRefused.make({ step, reason: `${ability}: ${issue}` }),
      ),
      Effect.annotateSpans({ "suco.step": step }),
    );

  const runAbility = (
    { id, run, with: given = {}, catch: caught = {} }: Run,
    known: Known,
    path: string,
  ): Output =>
    call(run, Option.getOrNull(valueOf(given, known)), path + id).pipe(
      Effect.asSome,
      Effect.catchTag("AbilityFailed", (failure) => {
        const { error } = failure;
        const name = Predicate.hasProperty(error, "_tag") ? error._tag : "";
        const block =
          typeof name === "string" && Object.hasOwn(caught, name)
            ? caught[name]
            : undefined;
        return block === undefined
          ? Effect.fail(failure)
          : runBlock(block, { ...known, error }, `${path}${id}/`);
      }),
    );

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
    const outputs = yield* Effect.forEach(
      items,
      (item, i) =>
        runBlock(block, { ...known, [as]: item }, `${path}${id}[${i}]/`),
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
