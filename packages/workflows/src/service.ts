import { Array, Effect, Option, Schema } from "effect";
import { Jsonc, Yaml } from "effect/encoding";
import { Ability, type AbilityImplementation, lastResult } from "suco";
import { WorkflowInvalid } from "./errors.ts";
import { checkWorkflow } from "./internal/check.ts";
import { problemsIn } from "./internal/problems.ts";
import { makeRunBlock } from "./internal/run.ts";
import { isFields } from "./internal/values.ts";
import { type Block, type Step, Workflow } from "./schemas.ts";

/** The names of the files that a workflow can have, and the format of each. */
export const WORKFLOW_FILES = {
  "workflow.yaml": "yaml",
  "workflow.jsonc": "jsonc",
} as const;

const PARSE = {
  yaml: Yaml.parse,
  jsonc: (text: string) => Jsonc.parse(text, { allowTrailingComma: true }),
};

const decode = Schema.decodeUnknownEffect(Workflow, {
  onExcessProperty: "error",
  errors: "all",
});

/** Read the text of a workflow. This does not check yet if its abilities exist. */
export const readWorkflow = (text: string, format: keyof typeof PARSE) =>
  Effect.fromResult(PARSE[format](text)).pipe(
    Effect.mapError(({ message }) =>
      WorkflowInvalid.make({ problems: [message] }),
    ),
    Effect.flatMap((data) =>
      decode(data).pipe(
        Effect.mapError(({ issue }) =>
          WorkflowInvalid.make({ problems: problemsIn(issue) }),
        ),
      ),
    ),
  );

/** An ability that a workflow can call. */
export type Callable = Pick<
  AbilityImplementation<unknown, unknown>,
  "bound" | "contract"
>;

const abilitiesOf = (step: Step): ReadonlyArray<string> => {
  if ("run" in step) {
    return [step.run, ...Object.values(step.catch ?? {}).flatMap(abilitiesIn)];
  }
  if ("each" in step) {
    return abilitiesIn(step);
  }
  if ("fail" in step) {
    return [];
  }
  const { cases, else: other } = step;
  return [...cases, ...(other === "skip" ? [] : [other])].flatMap(abilitiesIn);
};

/** The names of the abilities that a workflow, or a part of one, can call. */
export const abilitiesIn = ({ steps = [] }: Block): ReadonlyArray<string> => [
  ...new Set(steps.flatMap(abilitiesOf)),
];

/**
 * Make an ability of a workflow. It can use only `abilities`. The file has no code, and nothing
 * in it is run as code.
 */
export const workflowAbility = Effect.fnUntraced(function* (
  name: string,
  file: Workflow,
  abilities: ReadonlyArray<Callable>,
) {
  const byName = new Map(abilities.map((one) => [one.contract.name, one]));
  const problems: Array<string> = [];
  const { input, output, uses, errors, usesLast } = checkWorkflow(
    file,
    (used) => byName.get(used)?.contract,
    (place, problem) => {
      if (problem !== undefined) {
        problems.push(`${place}: ${problem}`);
      }
    },
  );
  if (Array.isArrayNonEmpty(problems)) {
    return yield* WorkflowInvalid.make({ problems });
  }
  const used = abilities.filter(({ contract }) => uses.has(contract));
  const Declared = Ability(name, {
    description: file.description,
    // The abilities that it uses can raise this.
    effect: "reads",
    input,
    output,
    errors,
    uses: used,
    keepResults: file.keepResults ?? 0,
  });
  return Declared.implement(
    Effect.gen(function* () {
      const bound = yield* Effect.forEach(used, (one) => one.bound);
      const runBlock = makeRunBlock(
        new Map(bound.map((one) => [one.contract.name, one])),
      );
      return Effect.fnUntraced(function* (given) {
        const last = usesLast
          ? Option.getOrUndefined(yield* lastResult)
          : undefined;
        const known = {
          input: given,
          ...(last && { last }),
        };
        return yield* runBlock(file, known, "").pipe(
          // The check refuses an output that has no fields.
          Effect.map(Option.filter(isFields)),
          Effect.map(Option.getOrElse(() => ({}))),
        );
      });
    }),
  );
});
