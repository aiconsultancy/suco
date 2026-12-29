import { Array, Effect, Equal, Option, Schema, SchemaAST } from "effect";
import type { AbilityContract } from "suco";
import type { EventServiceContract } from "suco/services";
import type { DaemonConfig, TriggerConfig } from "../schemas.ts";
import {
  flattenUnion,
  isOpenAst,
  isJsonObject,
  inspectMappingString,
  validateTargetInput,
} from "./trigger-input.ts";

/** Static or runtime trigger routing failure. */
export class DaemonRouteInvalid extends Schema.TaggedError<DaemonRouteInvalid>()(
  "DaemonRouteInvalid",
  {
    trigger: Schema.String,
    problems: Schema.NonEmptyArray(Schema.String),
  },
) {}

/** A validated trigger bound to its resolved service contract and target ability contract. */
export interface CompiledTrigger {
  readonly name: string;
  readonly config: TriggerConfig;
  readonly serviceType: string;
  readonly target: AbilityContract;
  readonly eventSchema: Schema.Top;
}

const fieldSchemaAt = (
  ast: SchemaAST.AST,
  segment: string,
): {
  readonly found: boolean;
  readonly types: ReadonlyArray<SchemaAST.AST>;
} => {
  const choices = flattenUnion(ast);
  if (choices.length === 0) {
    return { found: false, types: [] };
  }
  const matched: Array<SchemaAST.AST> = [];
  for (const choice of choices) {
    if (isOpenAst(choice)) {
      matched.push(choice);
      continue;
    }
    if (!SchemaAST.isObjects(choice)) {
      continue;
    }
    const prop = choice.propertySignatures.find(
      (sig) => String(sig.name) === segment,
    );
    if (prop !== undefined) {
      matched.push(prop.type);
      continue;
    }
    const [indexSig] = choice.indexSignatures;
    if (indexSig !== undefined && !SchemaAST.isNever(indexSig.type)) {
      matched.push(indexSig.type);
    }
  }
  return { found: matched.length > 0, types: matched };
};

/**
 * Verify that a dotted path (e.g. `"schedule"` or `"meta.key"`) can exist on the event schema.
 * Rejects empty segments, leading/trailing dots, and prototype-pollution keys.
 */
const checkPathSegments = (
  path: string,
):
  | { readonly ok: true; readonly segments: ReadonlyArray<string> }
  | { readonly ok: false; readonly reason: string } => {
  if (path.length === 0) {
    return { ok: false, reason: "empty event field path" };
  }
  const segments = path.split(".");
  for (const segment of segments) {
    if (segment.length === 0) {
      return { ok: false, reason: `invalid event field path "${path}"` };
    }
    if (
      segment === "__proto__" ||
      segment === "prototype" ||
      segment === "constructor"
    ) {
      return {
        ok: false,
        reason: `disallowed segment "${segment}" in path "${path}"`,
      };
    }
  }
  return { ok: true, segments };
};

const pathExistsOnSchema = (
  schema: Schema.Top,
  segments: ReadonlyArray<string>,
): boolean => {
  let current: ReadonlyArray<SchemaAST.AST> = [schema.ast];
  for (const segment of segments) {
    const next: Array<SchemaAST.AST> = [];
    for (const ast of current) {
      const lookup = fieldSchemaAt(ast, segment);
      if (lookup.found) {
        next.push(...lookup.types);
      }
    }
    if (next.length === 0) {
      return false;
    }
    current = next;
  }
  return true;
};

/**
 * Read a dotted field path from a live event payload using own-property lookups only.
 */
export const readEventPath = (
  payload: Schema.Json,
  segments: ReadonlyArray<string>,
): Option.Option<Schema.Json> => {
  let current: Schema.Json | undefined = payload;
  for (const segment of segments) {
    if (
      current === undefined ||
      !isJsonObject(current) ||
      !Object.hasOwn(current, segment)
    ) {
      return Option.none();
    }
    current = current[segment];
  }
  return Option.fromUndefinedOr(current);
};

const checkMappingValue = (
  value: Schema.Json,
  eventSchema: Schema.Top,
  place: string,
  problems: Array<string>,
): void => {
  if (typeof value === "string") {
    const inspected = inspectMappingString(value);
    if (inspected.kind === "ref") {
      const segments = inspected.path.split(".");
      if (
        inspected.path.length === 0 ||
        segments.some(
          (s) =>
            s.length === 0 ||
            s === "__proto__" ||
            s === "prototype" ||
            s === "constructor",
        )
      ) {
        problems.push(`${place}: invalid event reference "${value}"`);
      } else if (!pathExistsOnSchema(eventSchema, segments)) {
        problems.push(
          `${place}: event field "${inspected.path}" is not declared on the event schema`,
        );
      }
    }
    return;
  }
  if (globalThis.Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      checkMappingValue(item, eventSchema, `${place}[${index}]`, problems);
    }
    return;
  }
  if (isJsonObject(value)) {
    for (const [key, nested] of Object.entries(value)) {
      checkMappingValue(nested, eventSchema, `${place}.${key}`, problems);
    }
  }
};

/**
 * Validate a single trigger statically against its service instance, event schema,
 * target ability contract, match paths, input mappings, and destructive guard.
 */
export const compileTrigger = (
  name: string,
  trigger: TriggerConfig,
  serviceContract: EventServiceContract | undefined,
  targetContract: AbilityContract | undefined,
): Effect.Effect<CompiledTrigger, DaemonRouteInvalid> => {
  const problems: Array<string> = [];

  if (serviceContract === undefined) {
    return Effect.fail(
      DaemonRouteInvalid.make({
        trigger: name,
        problems: [`unknown service instance "${trigger.service}"`],
      }),
    );
  }

  const eventSchema = Object.hasOwn(serviceContract.events, trigger.event)
    ? serviceContract.events[trigger.event]
    : undefined;
  if (eventSchema === undefined) {
    problems.push(
      `service "${serviceContract.name}" does not declare event "${trigger.event}"`,
    );
  }

  if (targetContract === undefined) {
    problems.push(`unknown target ability "${trigger.target}"`);
  } else if (
    targetContract.effect === "destroys" &&
    trigger.allowDestroys !== true
  ) {
    problems.push(
      `target "${targetContract.name}" has effect "destroys"; set allowDestroys: true on trigger "${name}"`,
    );
  }

  if (eventSchema !== undefined) {
    validateMatchAndInput(trigger, eventSchema, problems);
  }

  if (targetContract !== undefined) {
    validateTargetInput(trigger, targetContract, problems);
  }

  if (
    Array.isArrayNonEmpty(problems) ||
    eventSchema === undefined ||
    targetContract === undefined
  ) {
    return Effect.fail(
      DaemonRouteInvalid.make({
        trigger: name,
        problems: Array.isArrayNonEmpty(problems)
          ? problems
          : [`trigger "${name}" could not be compiled`],
      }),
    );
  }

  return Effect.succeed({
    name,
    config: trigger,
    serviceType: serviceContract.name,
    target: targetContract,
    eventSchema,
  });
};

const validateMatchAndInput = (
  trigger: TriggerConfig,
  eventSchema: Schema.Top,
  problems: Array<string>,
): void => {
  if (trigger.match !== undefined) {
    for (const path of Object.keys(trigger.match)) {
      const checked = checkPathSegments(path);
      if (!checked.ok) {
        problems.push(`match.${path}: ${checked.reason}`);
      } else if (!pathExistsOnSchema(eventSchema, checked.segments)) {
        problems.push(
          `match.${path}: event field "${path}" is not declared on event "${trigger.event}"`,
        );
      }
    }
  }
  if (trigger.input !== undefined) {
    for (const [key, value] of Object.entries(trigger.input)) {
      checkMappingValue(value, eventSchema, `input.${key}`, problems);
    }
  }
};

/**
 * Validate all triggers in a `DaemonConfig` before dispatch or reload commit.
 */
export const compileTriggers = (
  config: DaemonConfig,
  resolveService: (instanceName: string) => EventServiceContract | undefined,
  resolveTarget: (trigger: TriggerConfig) => AbilityContract | undefined,
): Effect.Effect<
  ReadonlyArray<CompiledTrigger>,
  ReadonlyArray<DaemonRouteInvalid>
> =>
  Effect.gen(function* () {
    const triggers = config.triggers ?? {};
    const compiled: Array<CompiledTrigger> = [];
    const errors: Array<DaemonRouteInvalid> = [];
    for (const [name, trigger] of Object.entries(triggers)) {
      const serviceContract = resolveService(trigger.service);
      const targetContract = resolveTarget(trigger);
      const result = yield* Effect.result(
        compileTrigger(name, trigger, serviceContract, targetContract),
      );
      if (result._tag === "Success") {
        compiled.push(result.success);
      } else {
        errors.push(result.failure);
      }
    }
    return errors.length > 0 ? yield* Effect.fail(errors) : compiled;
  });

/**
 * Evaluate exact-equality `match` predicates against a live event payload.
 * Returns `true` when `match` is omitted or every declared field equals its expected JSON value.
 */
export const matchesEvent = (
  trigger: TriggerConfig,
  payload: Schema.Json,
): boolean => {
  const match = trigger.match;
  if (match === undefined) {
    return true;
  }
  for (const [path, expected] of Object.entries(match)) {
    const segments = path.split(".");
    if (
      path.length === 0 ||
      segments.some(
        (s) =>
          s.length === 0 ||
          s === "__proto__" ||
          s === "prototype" ||
          s === "constructor",
      )
    ) {
      return false;
    }
    const found = readEventPath(payload, segments);
    if (Option.isNone(found)) {
      return false;
    }
    if (!Equal.equals(found.value, expected)) {
      return false;
    }
  }
  return true;
};

const mapValue = (
  value: Schema.Json,
  payload: Schema.Json,
  triggerName: string,
  place: string,
): Effect.Effect<Schema.Json, DaemonRouteInvalid> => {
  if (typeof value === "string") {
    const inspected = inspectMappingString(value);
    if (inspected.kind === "literal") {
      return Effect.succeed(inspected.value);
    }
    const segments = inspected.path.split(".");
    const found = readEventPath(payload, segments);
    if (Option.isNone(found)) {
      return Effect.fail(
        DaemonRouteInvalid.make({
          trigger: triggerName,
          problems: [`${place}: event field "${inspected.path}" is missing`],
        }),
      );
    }
    return Effect.succeed(found.value);
  }
  if (globalThis.Array.isArray(value)) {
    return Effect.forEach(value, (item, index) =>
      mapValue(item, payload, triggerName, `${place}[${index}]`),
    );
  }
  if (isJsonObject(value)) {
    return Effect.gen(function* () {
      const entries: Array<readonly [string, Schema.Json]> = [];
      for (const [key, nested] of Object.entries(value)) {
        const mapped = yield* mapValue(
          nested,
          payload,
          triggerName,
          `${place}.${key}`,
        );
        entries.push([key, mapped]);
      }
      return Object.fromEntries(entries);
    });
  }
  return Effect.succeed(value);
};

/**
 * Map a live event payload into the target ability's JSON input object.
 * Does not evaluate expressions or execute code.
 */
export const mapTriggerInput = (
  triggerName: string,
  trigger: TriggerConfig,
  payload: Schema.Json,
): Effect.Effect<Readonly<Record<string, Schema.Json>>, DaemonRouteInvalid> =>
  Effect.gen(function* () {
    const mapping = trigger.input;
    if (mapping === undefined) {
      return {};
    }
    const entries: Array<readonly [string, Schema.Json]> = [];
    for (const [key, value] of Object.entries(mapping)) {
      const mapped = yield* mapValue(
        value,
        payload,
        triggerName,
        `input.${key}`,
      );
      entries.push([key, mapped]);
    }
    return Object.fromEntries(entries);
  });

/**
 * Return all compiled triggers that subscribe to `(serviceInstance, eventType)`
 * and match the live event payload by exact equality.
 */
export const selectTriggers = (
  triggers: ReadonlyArray<CompiledTrigger>,
  serviceInstance: string,
  eventType: string,
  payload: Schema.Json,
): ReadonlyArray<CompiledTrigger> =>
  triggers.filter(
    (compiled) =>
      compiled.config.service === serviceInstance &&
      compiled.config.event === eventType &&
      matchesEvent(compiled.config, payload),
  );
