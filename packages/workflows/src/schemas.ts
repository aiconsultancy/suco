import { Schema } from "effect";
import { AbilityReference } from "suco";

/**
 * In a reference, `.` comes before a field, and in the place of a step, `/` comes before a step in
 * it.
 */
const Id = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_-]*$/u, {
    message: "Expected letters, digits, - or _",
  }),
);

/** The parts of JSON Schema that an input can have. A misspelt part is a mistake. */
export interface InputType {
  readonly type:
    | "array"
    | "boolean"
    | "integer"
    | "number"
    | "object"
    | "string";
  readonly description?: string;
  /** The value if the caller leaves out the input. */
  readonly default?: Schema.Json;
  readonly enum?: ReadonlyArray<Schema.Json>;
  readonly pattern?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly items?: InputType;
  readonly properties?: Readonly<Record<string, InputType>>;
  readonly required?: ReadonlyArray<string>;
}
const optional = Schema.optionalKey;
const Json = optional(Schema.Json);
const Text = optional(Schema.String);
const Size = optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)));
const Limit = optional(Schema.Finite);

const ItsType = Schema.suspend((): Schema.Codec<InputType> => InputType);
export const InputType = Schema.Struct({
  type: Schema.Literals([
    "array",
    "boolean",
    "integer",
    "number",
    "object",
    "string",
  ]),
  description: Text,
  default: Json,
  enum: Schema.Json.pipe(Schema.NonEmptyArray, optional),
  pattern: Text,
  minLength: Size,
  maxLength: Size,
  minimum: Limit,
  maximum: Limit,
  minItems: Size,
  maxItems: Size,
  items: optional(ItsType),
  properties: optional(Schema.Record(Schema.String, ItsType)),
  required: Schema.String.pipe(Schema.Array, optional),
});

/** Steps in their order, and then the output. */
export interface Block {
  readonly steps?: ReadonlyArray<Step>;
  readonly output?: Schema.Json;
}

const Until = Schema.Struct({
  matches: Schema.Json,
  seconds: Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 3600 })),
  every: optional(
    Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 600 })),
  ),
});
export type Until = typeof Until.Type;

/** Call an ability. */
export interface Run {
  readonly id: string;
  readonly run: string;
  readonly with?: Readonly<Record<string, Schema.Json>>;
  readonly until?: Until;
  /** What to do instead, for an error of the ability. */
  readonly catch?: Readonly<Record<string, Block>>;
}

/** Do a block for each item of a list, and give the list of their outputs. */
export interface Each extends Block {
  readonly id: string;
  readonly each: Schema.Json;
  readonly as: string;
  readonly atOnce?: number;
}

/** Do the first block whose condition fits. */
export interface Match {
  readonly id: string;
  readonly match: Schema.Json;
  readonly cases: ReadonlyArray<Block & { readonly matches: Schema.Json }>;
  readonly else: Block | "skip";
}

/** End the workflow with an error that has this reason. */
export interface Fail {
  readonly id: string;
  readonly fail: Schema.Json;
}

export type Step = Each | Fail | Match | Run;

const ItsStep = Schema.suspend((): Schema.Codec<Step> => Step);
const blockFields = {
  steps: ItsStep.pipe(Schema.Array, optional),
  output: Json,
};
const Block = Schema.Struct(blockFields);

const Step = Schema.Union([
  Schema.Struct({
    id: Id,
    run: AbilityReference,
    with: optional(Schema.Record(Schema.String, Schema.Json)),
    until: optional(Until),
    catch: optional(Schema.Record(Schema.String, Block)),
  }),
  Schema.Struct({
    id: Id,
    each: Schema.Json,
    as: Id,
    atOnce: optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
    ),
    ...blockFields,
  }),
  Schema.Struct({
    id: Id,
    match: Schema.Json,
    cases: Schema.NonEmptyArray(
      Schema.Struct({ matches: Schema.Json, ...blockFields }),
    ),
    else: Schema.Union([Schema.Literal("skip"), Block]),
  }),
  Schema.Struct({ id: Id, fail: Schema.Json }),
]);

/** `workflow.yaml` or `workflow.jsonc`: an ability that needs no code. */
export const Workflow = Schema.Struct({
  description: Schema.NonEmptyString,
  /** As in the contract of an ability. */
  keepResults: optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  input: optional(Schema.Record(Id, InputType)),
  steps: Schema.NonEmptyArray(Step),
  output: optional(Schema.Record(Schema.String, Schema.Json)),
});
export type Workflow = typeof Workflow.Type;
