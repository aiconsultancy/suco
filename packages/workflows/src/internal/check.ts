import { Equal, Option, Schema, SchemaAST } from "effect";
import { type AbilityContract, StateUnavailable } from "suco";
import { StepRefused } from "../errors.ts";
import type { Block, Each, Match, Run, Step, Workflow } from "../schemas.ts";
import { pathsIn, problemOf } from "./conditions.ts";
import { checkInput } from "./inputs.ts";
import {
  choicesOf,
  codecOf,
  fieldsOf,
  isOpen,
  itemOf,
  type JsonCodec,
  jsonOf,
  misfitOf,
  nameOf,
  NEVER,
  oneOf,
  problemOfData,
  type Typed,
  typed,
  unionOf,
} from "./types.ts";
import { makeTypeOf, quoted, type Report, type Scope } from "./typing.ts";
import { formOf, isData, plainKey, valueOf } from "./values.ts";

type Json = Schema.Json;
type Failure = AbilityContract["errors"][number];

// Two errors can encode as the same JSON but decode a field to different types.
const errorShape = (error: Failure) => ({
  encoded: error.pipe(Schema.toCodecJson, Schema.toJsonSchemaDocument),
  decoded: error.pipe(Schema.toType, Schema.toJsonSchemaDocument),
});

/** What the file says, as an ability declares it. */
export interface Checked {
  readonly input: Readonly<Record<string, JsonCodec>>;
  readonly output: Readonly<Record<string, JsonCodec>>;
  readonly uses: ReadonlySet<AbilityContract>;
  readonly errors: ReadonlyArray<Failure>;
  /** Whether a step or the output needs the last result. */
  readonly usesLast: boolean;
}

/**
 * What the last call gave. There can be none, and an older version of the file can have given something else,
 * so only the names of the fields are known.
 */
const lastOf = (output: Workflow["output"]) => {
  const fields = Object.keys(output).map(
    (name) => [plainKey(name), Schema.optionalKey(Schema.Json)] as const,
  );
  const result = Schema.Struct({
    at: Schema.String,
    output: Schema.Struct(Object.fromEntries(fields)),
  });
  return typed(result.ast, true);
};

/**
 * Follow the types through the file, so that a workflow that starts has all that its steps
 * need. `contractOf` gives an ability that it can call.
 */
export const checkWorkflow = (
  { input, keepResults, ...file }: Workflow,
  contractOf: (name: string) => AbilityContract | undefined,
  report: Report,
): Checked => {
  const uses = new Set<AbilityContract>();
  const errors = new Map<string, Failure>();
  const names = new Set<string>();
  const { typeOf, typeOfPresent } = makeTypeOf(report, names);
  const { typeOf: typeInCondition } = makeTypeOf(report, names, true);
  // For what an earlier check has reported already.
  const quiet = makeTypeOf(() => undefined, names);

  const add = (scope: Scope, name: string, type: Typed, place: string) => {
    report(
      place,
      scope.has(name) || name === "error"
        ? `there is already something with the name "${name}"`
        : undefined,
    );
    return new Map(scope).set(name, type);
  };

  /** The caller of the workflow knows an error only by its name. */
  const addError = (error: Failure, place: string) => {
    const other = errors.get(error.identifier) ?? error;
    report(
      place,
      other === error || Equal.equals(errorShape(other), errorShape(error))
        ? undefined
        : `an earlier step has another error with the name ${error.identifier}, so catch one of them`,
    );
    errors.set(error.identifier, error);
  };

  /** A step sees the steps before it. Nothing outside of the block sees them. */
  const typeOfBlock = (block: Block, scope: Scope, place: string): Typed => {
    let known = scope;
    for (const [i, step] of (block.steps ?? []).entries()) {
      const here = `${place}steps[${i}]`;
      known = add(known, step.id, typeOfStep(step, known, here), `${here}.id`);
    }
    return block.output === undefined
      ? NEVER
      : typeOf(block.output, known, `${place}output`);
  };

  const checkGiven = (
    { name: ability, input: wanted }: AbilityContract,
    given: Readonly<Record<string, Json>>,
    scope: Scope,
    place: string,
  ) => {
    const ast = jsonOf(wanted);
    const fields = SchemaAST.isObjects(ast) ? fieldsOf(ast) : [];
    for (const { name, maybe } of fields) {
      const isMissing = !maybe && !Object.hasOwn(given, name);
      report(place, isMissing ? `${ability} needs "${name}"` : undefined);
    }
    for (const [name, value] of Object.entries(given)) {
      const here = `${place}.${name}`;
      const field = fields.find((one) => one.name === name);
      if (field === undefined) {
        const known = quoted(fields.map((one) => one.name));
        report(here, `${ability} has no such input, only ${known}`);
      } else if (isData(value)) {
        // The whole value is in the file, so this can also check rules such as a pattern.
        const codec = codecOf(typed(field.ast));
        const data = Option.getOrNull(valueOf(value, {}));
        report(here, problemOfData(codec, data));
      } else {
        const type = (field.maybe === true ? typeOf : typeOfPresent)(
          value,
          scope,
          here,
        );
        report(here, misfitOf(type.ast, jsonOf(codecOf(typed(field.ast)))));
      }
    }
  };

  const typeOfRun = (
    { run, with: given = {}, catch: caught = {}, until }: Run,
    scope: Scope,
    place: string,
  ) => {
    const contract = contractOf(run);
    if (contract === undefined) {
      report(`${place}.run`, `there is no ability "${run}"`);
      return typed(Schema.Json.ast);
    }
    uses.add(contract);
    checkGiven(contract, given, scope, `${place}.with`);
    for (const error of contract.errors) {
      if (!Object.hasOwn(caught, error.identifier)) {
        addError(error, place);
      }
    }
    const instead = Object.entries(caught).map(([name, block]) => {
      const here = `${place}.catch.${name}`;
      const error = contract.errors.find((one) => one.identifier === name);
      const known = quoted(contract.errors.map((one) => one.identifier));
      report(
        here,
        error ? undefined : `${run} has no such error, only ${known}`,
      );
      report(
        here,
        until && (block.steps !== undefined || block.output === undefined)
          ? "with until, a catch can only have an output"
          : undefined,
      );
      const type = typed(error ? jsonOf(error) : Schema.Json.ast);
      // What a case knows of the error outside is not true for this one.
      const others = [...scope].filter(([key]) => !key.startsWith("error."));
      const inside = new Map(others).set("error", type);
      return typeOfBlock(block, inside, `${here}.`);
    });
    const output = oneOf([contract.output.pipe(jsonOf, typed), ...instead]);
    if (until !== undefined) {
      const here = `${place}.until`;
      report(
        here,
        contract.effect === "reads"
          ? undefined
          : `until can only repeat an ability that reads, but ${run} has the effect ${contract.effect}`,
      );
      const { seconds, every = 0 } = until;
      report(
        `${here}.every`,
        every > seconds
          ? "every is longer than seconds, so the step would ask only once"
          : undefined,
      );
      const condition = `${here}.matches`;
      report(
        condition,
        problemOf(output, until.matches, (value) =>
          typeInCondition(value, scope, condition),
        ),
      );
    }
    return output;
  };

  const typeOfEach = (
    { each, as, ...block }: Each,
    scope: Scope,
    place: string,
  ) => {
    const list = typeOfPresent(each, scope, `${place}.each`);
    const items = choicesOf(list.ast).map((one) => {
      if (SchemaAST.isArrays(one)) {
        return itemOf(one);
      }
      report(
        `${place}.each`,
        isOpen(one) ? undefined : `${nameOf(one)} is not a list`,
      );
      return Schema.Json.ast;
    });
    const inside = add(scope, as, typed(unionOf(items)), `${place}.as`);
    const { ast } = typeOfBlock(block, inside, `${place}.`);
    return typed(Schema.Array(codecOf(typed(ast))).ast);
  };

  /** In a case, all that `matches` asks for is there. */
  const scopeOfCase = (match: Json, matches: Json, scope: Scope): Scope => {
    const form = formOf(match);
    const paths =
      form._tag === "From" ? pathsIn(matches, form.path.join(".")) : [];
    return new Map([
      ...scope,
      ...paths.map((path) => {
        const { ast } = quiet.typeOf({ $from: path }, scope, "");
        return [path, typed(ast)] as const;
      }),
    ]);
  };

  const typeOfMatch = (
    { match, cases, else: other }: Match,
    scope: Scope,
    place: string,
  ) => {
    const it = typeOf(match, scope, `${place}.match`);
    const types = cases.map(({ matches, ...block }, i) => {
      const here = `${place}.cases[${i}]`;
      const problem = problemOf(it, matches, (value) =>
        typeInCondition(value, scope, `${here}.matches`),
      );
      report(`${here}.matches`, problem);
      const inside = scopeOfCase(match, matches, scope);
      return typeOfBlock(block, inside, `${here}.`);
    });
    return oneOf([
      ...types,
      other === "skip" ? NEVER : typeOfBlock(other, scope, `${place}.else.`),
    ]);
  };

  const typeOfStep = (step: Step, scope: Scope, place: string) => {
    if ("run" in step) {
      return typeOfRun(step, scope, place);
    }
    return "each" in step
      ? typeOfEach(step, scope, place)
      : typeOfMatch(step, scope, place);
  };

  const { fields, type } = checkInput(input, report);
  const start = new Map([["input", type]]);
  if (keepResults !== undefined) {
    start.set("last", lastOf(file.output));
  }
  const { ast } = typeOfBlock(file, start, "");
  const outputs = SchemaAST.isObjects(ast) ? fieldsOf(ast) : undefined;
  const usesLast = keepResults !== undefined && names.has("last");
  addError(StepRefused, "steps");
  if (usesLast) {
    addError(StateUnavailable, "keepResults");
  }
  report("output", outputs ? undefined : `${nameOf(ast)} has no fields`);
  return {
    input: fields,
    output: Object.fromEntries(
      (outputs ?? []).map((field) => [field.name, codecOf(field)]),
    ),
    uses,
    errors: [...errors.values()],
    usesLast,
  };
};
