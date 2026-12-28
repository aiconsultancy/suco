import { Result, Schema, SchemaAST } from "effect";

type AST = SchemaAST.AST;
export type JsonCodec = Schema.Codec<Schema.Json>;

/** What a value can be, as JSON. */
export interface Typed {
  readonly ast: AST;
  /** Whether the value can be missing. `unknown` is for a part of a value that can be anything. */
  readonly maybe: boolean | "unknown";
}

export const typed = (ast: AST, maybe: Typed["maybe"] = false): Typed => ({
  ast,
  maybe,
});
export const NEVER = typed(SchemaAST.never, true);

/** The codec of a value. As a field, it can be missing only if the value can. */
export const codecOf = ({ ast, maybe }: Typed): JsonCodec => {
  const codec = Schema.make<JsonCodec>(ast);
  if (SchemaAST.isOptional(ast) === (maybe !== false)) {
    return codec;
  }
  return maybe === false ? Schema.Union([codec]) : Schema.optionalKey(codec);
};

/**
 * What is wrong with a value of the file, in one line. A place in this text is a place in the
 * value, and not in the file.
 */
export const problemOfData = (codec: JsonCodec, data: Schema.Json) => {
  const decoded = Schema.decodeResult(codec, { onExcessProperty: "error" })(
    data,
  );
  return Result.isFailure(decoded)
    ? decoded.failure.message.split("\n")[0]
    : undefined;
};

/** The JSON that a Schema gives and takes. */
export const jsonOf = (schema: Schema.Top) =>
  schema.pipe(Schema.toCodecJson, Schema.toEncoded).ast;

export const unionOf = (asts: ReadonlyArray<AST>): AST => {
  const all = [...new Set(asts)].filter((ast) => !SchemaAST.isNever(ast));
  const [first = SchemaAST.never, ...others] = all;
  return others.length === 0
    ? first
    : Schema.Union(all.map((ast) => Schema.make(ast))).ast;
};

export const worstOf = (all: ReadonlyArray<Typed>) =>
  all.some(({ maybe }) => maybe === true) ||
  (all.some(({ maybe }) => maybe === "unknown") && "unknown");

/** The type of a value that has one of these types, and Suco does not know which. */
export const oneOf = (all: ReadonlyArray<Typed>) =>
  typed(unionOf(all.map(({ ast }) => ast)), worstOf(all));

/**
 * Effect writes these numbers as texts, because JSON does not have them. Here they count as
 * numbers.
 */
const NO_NUMBERS: ReadonlyArray<unknown> = ["Infinity", "-Infinity", "NaN"];

const flat = (ast: AST): ReadonlyArray<AST> => {
  if (SchemaAST.isUnion(ast)) {
    return ast.types.flatMap(flat);
  }
  return SchemaAST.isNever(ast) ? [] : [ast];
};

/** Each type that a value can have. None of them is a union. */
export const choicesOf = (ast: AST): ReadonlyArray<AST> => {
  const all = flat(SchemaAST.isSuspend(ast) ? ast.thunk() : ast);
  return all.some(SchemaAST.isNumber)
    ? all.filter(
        (one) =>
          !(SchemaAST.isLiteral(one) && NO_NUMBERS.includes(one.literal)),
      )
    : all;
};

const KINDS = [
  [SchemaAST.isString, "a text"],
  [SchemaAST.isTemplateLiteral, "a text"],
  [SchemaAST.isNumber, "a number"],
  [SchemaAST.isBoolean, "true or false"],
  [SchemaAST.isNull, "null"],
  [SchemaAST.isArrays, "a list"],
  [SchemaAST.isObjects, "an object"],
] as const;

const nameOfOne = (ast: AST) => {
  if (SchemaAST.isLiteral(ast)) {
    const { literal } = ast;
    return typeof literal === "string" ? `"${literal}"` : String(literal);
  }
  return KINDS.find(([is]) => is(ast))?.[1];
};

/** Whether the value can be anything. Then Suco knows its type only when the workflow runs. */
export const isOpen = (ast: AST) => nameOfOne(ast) === undefined;

export const nameOf = (ast: AST) =>
  [...new Set(choicesOf(ast).map((one) => nameOfOne(one) ?? "anything"))].join(
    " or ",
  ) || "nothing";

/** The type of the items of a list. */
export const itemOf = ({ elements, rest }: SchemaAST.Arrays) =>
  unionOf([...elements, ...rest]);

/** The types in a list, and in the lists in it. */
export const leavesOf = (
  ast: AST,
  begun: ReadonlySet<AST> = new Set(),
): ReadonlyArray<AST> =>
  choicesOf(ast).flatMap((one) => {
    if (!SchemaAST.isArrays(one)) {
      return [one];
    }
    return begun.has(one)
      ? []
      : leavesOf(itemOf(one), new Set([...begun, one]));
  });

export const fieldsOf = (ast: SchemaAST.Objects) =>
  ast.propertySignatures.map(({ name, type }) => ({
    name: String(name),
    ...typed(type, SchemaAST.isOptional(type)),
  }));

/** The type of a field of an object, or of each field that the object does not name. */
const fieldIn = (ast: SchemaAST.Objects, name: string): Typed | undefined => {
  const [others] = ast.indexSignatures;
  return (
    fieldsOf(ast).find((field) => field.name === name) ??
    (others && !SchemaAST.isNever(others.type)
      ? typed(others.type, "unknown")
      : undefined)
  );
};

/** The type of the field `name` of a value, if the value can have it. */
export const lookUp = (value: Typed, name: string): Typed | undefined => {
  const choices = choicesOf(value.ast);
  const found = choices.flatMap((one) => {
    if (isOpen(one)) {
      return [typed(one, "unknown")];
    }
    return (SchemaAST.isObjects(one) && fieldIn(one, name)) || [];
  });
  const inAll = found.length === choices.length;
  return found.length === 0
    ? undefined
    : typed(
        unionOf(found.map(({ ast }) => ast)),
        worstOf([typed(value.ast, inAll ? value.maybe : true), ...found]),
      );
};

/**
 * The pairs that Suco already compares. A type can contain itself, and without this the comparison
 * would not end.
 */
type Begun = Map<AST, Set<AST>>;

const misfitOfFields = (
  from: SchemaAST.Objects,
  to: SchemaAST.Objects,
  begun: Begun,
): string | undefined => {
  const names = [from, to].flatMap(fieldsOf).map(({ name }) => name);
  for (const name of new Set(names)) {
    const found = fieldIn(from, name) ?? NEVER;
    const wanted = fieldIn(to, name);
    if (wanted === undefined) {
      return `there is no field "${name}"`;
    }
    if (found.maybe === true && wanted.maybe === false) {
      return `"${name}" is or can be missing`;
    }
    const reason = misfitOf(found.ast, wanted.ast, begun);
    if (reason !== undefined) {
      return `"${name}": ${reason}`;
    }
  }
  const [others, wantedOthers] = [from, to].map(
    ({ indexSignatures: [rest] }) => rest?.type,
  );
  return others && wantedOthers && misfitOf(others, wantedOthers, begun);
};

/** The type of a literal: a text for `"open"`, for example. */
const wide = ({ literal }: SchemaAST.Literal) => {
  if (typeof literal === "string") {
    return SchemaAST.string;
  }
  return typeof literal === "boolean" ? SchemaAST.boolean : SchemaAST.number;
};

const misfitOfParts = (from: AST, to: AST, begun: Begun) => {
  if (SchemaAST.isArrays(from) && SchemaAST.isArrays(to)) {
    return misfitOf(itemOf(from), itemOf(to), begun);
  }
  return SchemaAST.isObjects(from) && SchemaAST.isObjects(to)
    ? misfitOfFields(from, to, begun)
    : undefined;
};

const misfitOfOne = (from: AST, to: AST, begun: Begun): string | undefined => {
  const kind =
    SchemaAST.isLiteral(from) && !SchemaAST.isLiteral(to) ? wide(from) : from;
  const others = begun.get(from) ?? new Set();
  if (isOpen(from) || isOpen(to) || others.has(to)) {
    return undefined;
  }
  if (nameOfOne(kind) !== nameOfOne(to)) {
    return `${nameOf(from)} is not ${nameOf(to)}`;
  }
  begun.set(from, others.add(to));
  const misfit = misfitOfParts(from, to, begun);
  if (misfit !== undefined) {
    others.delete(to);
  }
  return misfit;
};

/**
 * Why a value of one type does not fit the other. Undefined if it fits. This looks at the shape,
 * and not at rules such as a pattern: the ability checks these when it runs.
 */
export const misfitOf = (
  from: AST,
  to: AST,
  begun: Begun = new Map(),
): string | undefined => {
  const wanted = choicesOf(to);
  for (const one of choicesOf(from)) {
    const reasons = wanted.map((choice) => misfitOfOne(one, choice, begun));
    if (!reasons.includes(undefined)) {
      return reasons.length === 1
        ? reasons[0]
        : `${nameOf(one)} is not ${nameOf(to)}`;
    }
  }
  return undefined;
};

/** How many items a list has at least. */
const sizeOf = ({ elements }: SchemaAST.Arrays) =>
  elements.filter((one) => !SchemaAST.isOptional(one)).length;
/** After its first items, a list can have any number of others, and then a fixed end. So each can be there. */
const itemAt = ({ elements, rest }: SchemaAST.Arrays, at: number) =>
  elements[at] ?? unionOf(rest);

const canPartsMeet = (one: AST, other: AST, begun: Begun): boolean => {
  if (SchemaAST.isArrays(one) && SchemaAST.isArrays(other)) {
    // Two lists without a fixed length can both be empty.
    const size = Math.max(sizeOf(one), sizeOf(other));
    return Array.from({ length: size }, (_, at) => at).every((at) =>
      canMeet(itemAt(one, at), itemAt(other, at), begun),
    );
  }
  if (!SchemaAST.isObjects(one) || !SchemaAST.isObjects(other)) {
    return true;
  }
  return [one, other].flatMap(fieldsOf).every(({ name }) => {
    const a = fieldIn(one, name) ?? NEVER;
    const b = fieldIn(other, name) ?? NEVER;
    const canBothMiss = a.maybe !== false && b.maybe !== false;
    return canBothMiss || canMeet(a.ast, b.ast, begun);
  });
};

const canMeetOne = (one: AST, other: AST, begun: Begun): boolean => {
  const others = begun.get(one) ?? new Set();
  if (isOpen(one) || isOpen(other) || others.has(other)) {
    return true;
  }
  const kindOf = (ast: AST, beside: AST) =>
    SchemaAST.isLiteral(ast) && !SchemaAST.isLiteral(beside) ? wide(ast) : ast;
  if (nameOfOne(kindOf(one, other)) !== nameOfOne(kindOf(other, one))) {
    return false;
  }
  begun.set(one, others.add(other));
  const canMeetHere = canPartsMeet(one, other, begun);
  if (!canMeetHere) {
    others.delete(other);
  }
  return canMeetHere;
};

/**
 * Whether a value can have both types, so that a value of one can equal a value of the other. Neither type
 * has to fit the other: each can be the wider one in another field.
 */
export const canMeet = (
  one: AST,
  other: AST,
  begun: Begun = new Map(),
): boolean =>
  choicesOf(one).some((a) =>
    choicesOf(other).some((b) => canMeetOne(a, b, begun)),
  );
