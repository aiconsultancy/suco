import { Result, Schema, SchemaAST } from "effect";

type AST = SchemaAST.AST;
export type JsonCodec = Schema.Codec<Schema.Json>;

/** What a value can be, as JSON. */
export interface Typed {
  readonly ast: AST;
  /** If it can be missing. `unknown` is for a part of a value that can be anything. */
  readonly maybe: boolean | "unknown";
}

export const typed = (ast: AST, maybe: Typed["maybe"] = false): Typed => ({
  ast,
  maybe,
});
export const NEVER = typed(SchemaAST.never, true);

/** For a field, one that can be missing. */
export const codecOf = ({ ast, maybe }: Typed): JsonCodec => {
  const codec = Schema.make<JsonCodec>(ast);
  return maybe !== false && !SchemaAST.isOptional(ast)
    ? Schema.optionalKey(codec)
    : codec;
};

/** What is wrong with a value of the file, in one line. The place in it is not of the file. */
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

/** One of `all`, and Suco does not know which. */
export const oneOf = (all: ReadonlyArray<Typed>) =>
  typed(unionOf(all.map(({ ast }) => ast)), worstOf(all));

/** How JSON has numbers that it does not know. They count as numbers. */
const NO_NUMBERS: ReadonlyArray<unknown> = ["Infinity", "-Infinity", "NaN"];

const flat = (ast: AST): ReadonlyArray<AST> => {
  if (SchemaAST.isUnion(ast)) {
    return ast.types.flatMap(flat);
  }
  return SchemaAST.isNever(ast) ? [] : [ast];
};

/** All that a value can be, each without a choice. */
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

/** It can be anything, so Suco knows it only when it is there. */
export const isOpen = (ast: AST) => nameOfOne(ast) === undefined;

export const nameOf = (ast: AST) =>
  [...new Set(choicesOf(ast).map((one) => nameOfOne(one) ?? "anything"))].join(
    " or ",
  ) || "nothing";

/** What a list has. */
export const itemOf = ({ elements, rest }: SchemaAST.Arrays) =>
  unionOf([...elements, ...rest]);

export const fieldsOf = (ast: SchemaAST.Objects) =>
  ast.propertySignatures.map(({ name, type }) => ({
    name: String(name),
    ...typed(type, SchemaAST.isOptional(type)),
  }));

/** The field of an object, or what each other field of it is. */
const fieldIn = (ast: SchemaAST.Objects, name: string): Typed | undefined => {
  const [others] = ast.indexSignatures;
  return (
    fieldsOf(ast).find((field) => field.name === name) ??
    (others && !SchemaAST.isNever(others.type)
      ? typed(others.type, "unknown")
      : undefined)
  );
};

/** The field `name` of a value, if it can have one. */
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

const isPlain = (ast: AST): ast is SchemaAST.Objects =>
  SchemaAST.isObjects(ast) && ast.indexSignatures.length === 0;

/** A list in which each item can be the same. */
const isList = (ast: AST): ast is SchemaAST.Arrays =>
  SchemaAST.isArrays(ast) && ast.elements.length === 0;

/** Whether a field of all these objects has another fixed value in each, such as `_tag`. */
const areToldApart = (all: ReadonlyArray<SchemaAST.Objects>) =>
  all.flatMap(fieldsOf).some(({ name }) => {
    const values = all.flatMap((one) => {
      const field = fieldIn(one, name);
      return field?.maybe === false && SchemaAST.isLiteral(field.ast)
        ? [field.ast.literal]
        : [];
    });
    return new Set(values).size === all.length;
  });

/** One object with each field that one of `all` has. */
const joinObjects = (all: ReadonlyArray<SchemaAST.Objects>): AST => {
  const either = typed(unionOf(all));
  const names = new Set(all.flatMap(fieldsOf).map(({ name }) => name));
  const fields = [...names].map(
    (name) => [name, codecOf(lookUp(either, name) ?? NEVER)] as const,
  );
  return Schema.Struct(Object.fromEntries(fields)).ast;
};

/** The same type, with `change` done to all that is directly in it. */
const mapInside = (ast: AST, change: (part: AST) => AST): AST => {
  if (isList(ast)) {
    const item = itemOf(ast);
    const next = change(item);
    return next === item ? ast : Schema.Array(codecOf(typed(next))).ast;
  }
  if (!isPlain(ast)) {
    return ast;
  }
  const fields = fieldsOf(ast);
  const next = fields.map((field) => ({ ...field, ast: change(field.ast) }));
  return next.every((field, i) => field.ast === fields[i]?.ast)
    ? ast
    : Schema.Struct(
        Object.fromEntries(next.map((field) => [field.name, codecOf(field)])),
      ).ast;
};

/**
 * The same with one object in place of a choice of objects. Effect takes the first of a choice
 * that fits a value, and leaves out the fields that only another one has.
 */
export const withoutChoice = (ast: AST): AST => {
  if (!SchemaAST.isUnion(ast)) {
    return mapInside(ast, withoutChoice);
  }
  const choices = flat(ast);
  const objects = choices.filter(isPlain);
  const lists = choices.filter(isList);
  const next = [
    ...(objects.length < 2 || areToldApart(objects)
      ? objects
      : [joinObjects(objects)]),
    ...(lists.length < 2
      ? lists
      : [Schema.Array(codecOf(typed(unionOf(lists.map(itemOf))))).ast]),
    ...choices.filter((one) => !isPlain(one) && !isList(one)),
  ].map((one) => mapInside(one, withoutChoice));
  return next.length === choices.length &&
    next.every((one) => choices.includes(one))
    ? ast
    : unionOf(next);
};

/** The pairs that Suco has begun to compare, because a type can have itself in it. */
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

/** A text for a literal text, and so on. */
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
 * Why a value of the one type is not good for the other, if so. It looks at the shape, and
 * not at rules such as a pattern: the ability checks these when it runs.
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
