import { Predicate, Schema, SchemaAST } from "effect";
import type { AbilityContract } from "suco";
import type { TriggerConfig } from "../schemas.ts";

const EVENT_REF_PREFIX = "$event.";
const ESCAPED_REF_PREFIX = "$$event.";

export const isJsonObject = (
  value: Schema.Json,
): value is Readonly<Record<string, Schema.Json>> =>
  Predicate.isObject(value) && !globalThis.Array.isArray(value);

const unwrapSuspend = (ast: SchemaAST.AST): SchemaAST.AST =>
  SchemaAST.isSuspend(ast) ? unwrapSuspend(ast.thunk()) : ast;

export const flattenUnion = (
  ast: SchemaAST.AST,
): ReadonlyArray<SchemaAST.AST> => {
  const current = unwrapSuspend(ast);
  if (SchemaAST.isUnion(current)) {
    return current.types.flatMap(flattenUnion);
  }
  return SchemaAST.isNever(current) ? [] : [current];
};

export const isOpenAst = (ast: SchemaAST.AST): boolean => {
  const current = unwrapSuspend(ast);
  return (
    SchemaAST.isAny(current) ||
    SchemaAST.isUnknown(current) ||
    (SchemaAST.isDeclaration(current) && !SchemaAST.isArrays(current))
  );
};

/** Parse a mapping value string if it starts with `$event.` or escaped `$$event.`. */
export const inspectMappingString = (
  value: string,
):
  | { readonly kind: "ref"; readonly path: string }
  | { readonly kind: "literal"; readonly value: string } => {
  if (value.startsWith(ESCAPED_REF_PREFIX)) {
    return { kind: "literal", value: value.slice(1) };
  }
  if (value.startsWith(EVENT_REF_PREFIX)) {
    return { kind: "ref", path: value.slice(EVENT_REF_PREFIX.length) };
  }
  return { kind: "literal", value };
};

const hasEventRef = (value: Schema.Json): boolean => {
  if (typeof value === "string") {
    return inspectMappingString(value).kind === "ref";
  }
  if (globalThis.Array.isArray(value)) {
    return value.some(hasEventRef);
  }
  if (isJsonObject(value)) {
    return Object.values(value).some(hasEventRef);
  }
  return false;
};

const unescapeStaticValue = (value: Schema.Json): Schema.Json => {
  if (typeof value === "string") {
    const inspected = inspectMappingString(value);
    return inspected.kind === "literal" ? inspected.value : value;
  }
  if (globalThis.Array.isArray(value)) {
    return value.map(unescapeStaticValue);
  }
  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, unescapeStaticValue(v)]),
    );
  }
  return value;
};

const isKeyAllowedByIndex = (
  indexSignatures: ReadonlyArray<SchemaAST.IndexSignature>,
  key: string,
): SchemaAST.AST | undefined => {
  for (const sig of indexSignatures) {
    if (SchemaAST.isNever(sig.type)) {
      continue;
    }
    const param = unwrapSuspend(sig.parameter);
    if (SchemaAST.isString(param)) {
      return sig.type;
    }
    if (SchemaAST.isTemplateLiteral(param)) {
      const check = Schema.decodeUnknownResult(
        Schema.make<Schema.Codec<unknown, unknown>>(param),
      );
      if (check(key)._tag === "Success") {
        return sig.type;
      }
    }
  }
  return undefined;
};

const validateStaticNode = (
  value: Schema.Json,
  targetAst: SchemaAST.AST,
  place: string,
  problems: Array<string>,
): void => {
  const staticValue = unescapeStaticValue(value);
  const result = Schema.decodeResult(
    Schema.make<Schema.Codec<unknown, unknown>>(targetAst),
    {
      onExcessProperty: "error",
      errors: "all",
    },
  )(staticValue);
  if (result._tag === "Failure") {
    problems.push(`${place}: invalid static input (${result.failure.message})`);
  }
};

const validateDynamicObject = (
  value: Readonly<Record<string, Schema.Json>>,
  targetAst: SchemaAST.Objects,
  place: string,
  problems: Array<string>,
): void => {
  for (const [key, nested] of Object.entries(value)) {
    const prop = targetAst.propertySignatures.find(
      (sig) => String(sig.name) === key,
    );
    if (prop !== undefined) {
      validateTargetValue(nested, prop.type, `${place}.${key}`, problems);
      continue;
    }
    const indexType = isKeyAllowedByIndex(targetAst.indexSignatures, key);
    if (indexType !== undefined) {
      validateTargetValue(nested, indexType, `${place}.${key}`, problems);
      continue;
    }
    problems.push(`${place}.${key}: unknown input key "${key}"`);
  }
  for (const sig of targetAst.propertySignatures) {
    const key = String(sig.name);
    if (!SchemaAST.isOptional(sig.type) && !Object.hasOwn(value, key)) {
      problems.push(`${place}.${key}: missing required input field "${key}"`);
    }
  }
};

const validateDynamicArray = (
  value: ReadonlyArray<Schema.Json>,
  targetAst: SchemaAST.Arrays,
  place: string,
  problems: Array<string>,
): void => {
  const restType = targetAst.rest[0];
  for (const [index, item] of value.entries()) {
    const elementType = targetAst.elements[index];
    if (elementType !== undefined) {
      validateTargetValue(item, elementType, `${place}[${index}]`, problems);
    } else if (restType !== undefined) {
      validateTargetValue(item, restType, `${place}[${index}]`, problems);
    } else {
      problems.push(`${place}[${index}]: unexpected array element`);
    }
  }
  for (const [index, elementType] of targetAst.elements.entries()) {
    if (index >= value.length && !SchemaAST.isOptional(elementType)) {
      problems.push(`${place}[${index}]: missing required array element`);
    }
  }
};

const validateTargetValue = (
  value: Schema.Json,
  rawAst: SchemaAST.AST,
  place: string,
  problems: Array<string>,
): void => {
  if (!hasEventRef(value)) {
    validateStaticNode(value, rawAst, place, problems);
    return;
  }
  const ast = unwrapSuspend(rawAst);
  if (isOpenAst(ast)) {
    return;
  }
  if (typeof value === "string") {
    // Dynamic event reference: path existence is checked against eventSchema.
    return;
  }
  if (SchemaAST.isUnion(ast)) {
    const branchErrors: Array<Array<string>> = [];
    for (const branch of flattenUnion(ast)) {
      const candidate: Array<string> = [];
      validateTargetValue(value, branch, place, candidate);
      if (candidate.length === 0) {
        return;
      }
      branchErrors.push(candidate);
    }
    problems.push(...(branchErrors[0] ?? [`${place}: invalid input value`]));
    return;
  }
  if (globalThis.Array.isArray(value)) {
    if (!SchemaAST.isArrays(ast)) {
      problems.push(`${place}: expected non-array value for target input`);
      return;
    }
    validateDynamicArray(value, ast, place, problems);
    return;
  }
  if (isJsonObject(value)) {
    if (!SchemaAST.isObjects(ast)) {
      problems.push(`${place}: expected non-object value for target input`);
      return;
    }
    validateDynamicObject(value, ast, place, problems);
  }
};

export const validateTargetInput = (
  trigger: TriggerConfig,
  targetContract: AbilityContract,
  problems: Array<string>,
): void => {
  const input: Schema.Json = trigger.input ?? {};
  const jsonCodec = Schema.toCodecJson(targetContract.input);
  validateTargetValue(input, jsonCodec.ast, "input", problems);
};
