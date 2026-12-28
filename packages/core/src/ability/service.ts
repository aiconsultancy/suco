import {
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
  type Scope,
} from "effect";
import { hideSecrets } from "../hide/index.ts";
import { RunLog } from "../runs/service.ts";
import {
  AbilityStates,
  type StateScope,
  StateUnavailable,
} from "../state/service.ts";
import {
  AbilityContractViolation,
  AbilityFailed,
  InvalidAbilityInput,
} from "./errors.ts";
import { checkedBefore, keepFields } from "./internal/json.ts";
import { type KeptResult, LastResult, resultsOf } from "./internal/results.ts";
import {
  type AbilitySecrets,
  unlessHidden,
  hideDeclared,
  readSecrets,
  type SecretDeclarations,
  secretsFor,
} from "./internal/secrets.ts";
export {
  isScheme,
  makeSecretReaders,
  SecretReaders,
} from "./internal/readers.ts";
import {
  type AbilityState,
  connectState,
  type StateDeclaration,
} from "./internal/state.ts";
import type { AbilityEffect } from "./schemas.ts";

type Fields = Schema.Struct.Fields;
type PureFields = Readonly<Record<string, Schema.Codec<unknown, unknown>>>;
/** A `Schema.TaggedError` class. Its identifier names the error to callers. */
type TaggedError = Schema.Codec<{ readonly _tag: string }, unknown> & {
  readonly identifier: string;
};

/** Identifies an ability in the requirements of an Effect or a Layer. */
export interface AbilityKey<Name extends string> {
  readonly "~suco/Ability": Name;
}

/** What an ability takes, what it returns, how it fails and what it calls. */
export interface AbilityContract<
  Name extends string = string,
  Input extends Schema.Top = Schema.Top,
  Output extends Schema.Top = Schema.Top,
  Failure extends Schema.Top = Schema.Top,
> {
  readonly name: Name;
  /** Unique to this contract, so another with the same name cannot replace it. */
  readonly key: string;
  readonly description: string;
  /** The most severe effect of this ability and of the abilities it uses. */
  readonly effect: AbilityEffect;
  readonly uses: ReadonlyArray<AbilityContract>;
  readonly input: Input;
  readonly output: Output;
  readonly errors: ReadonlyArray<TaggedError>;
  /** All of `errors`, as one Schema. */
  readonly error: Failure;
  /** What it remembers between calls. */
  readonly state: Option.Option<StateDeclaration>;
  /** How many of its latest results Suco keeps. */
  readonly keepResults: number;
  /** The secrets that it and the abilities it uses need, and what each is. */
  readonly secrets: SecretDeclarations;
  /** The kind of address that it reads secrets from, if it is a secret reader. */
  readonly scheme: Option.Option<string>;
}

export interface AnyAbility {
  readonly contract: AbilityContract;
}

/** What `Ability` returns, for code that works with every ability. */
export interface AbilityClass<Name extends string, I, O, E> {
  readonly contract: AbilityContract<
    Name,
    Schema.Codec<I, unknown>,
    Schema.Codec<O, unknown>,
    Schema.Codec<E, unknown>
  >;
  /** The same as `yield*` on the class. */
  readonly handler: Effect.Effect<
    (input: I) => Effect.Effect<O, E>,
    never,
    AbilityKey<Name>
  >;
}

/** An ability joined to its implementation, callable with JSON. */
export interface BoundAbility extends AnyAbility {
  readonly invoke: (
    input: unknown,
  ) => Effect.Effect<Schema.Json, InvalidAbilityInput | AbilityFailed>;
  readonly state: Option.Option<{
    readonly scope: StateScope;
    /** As stored. None if it remembers nothing here. */
    readonly stored: Effect.Effect<Option.Option<unknown>, StateUnavailable>;
    readonly clear: Effect.Effect<void, StateUnavailable>;
  }>;
  /**
   * The results that it kept. They can come from an earlier version of the ability, also if this
   * version keeps none.
   */
  readonly results: {
    /** Oldest first. */
    readonly stored: Effect.Effect<ReadonlyArray<KeptResult>, StateUnavailable>;
    readonly clear: Effect.Effect<void, StateUnavailable>;
  };
}

/** Marks what `implement` returns. */
const Implementation: unique symbol = Symbol("suco/ability/Implementation");

/** What the catalogue registers. */
export interface AbilityImplementation<Err, R> extends AnyAbility {
  readonly [Implementation]: true;
  readonly layer: Layer.Layer<never, Err, R>;
  readonly bound: Effect.Effect<BoundAbility, never, AbilityKey<string>>;
  /** The same ability, for a user who knows it by another name. */
  readonly withName: (name: string) => AbilityImplementation<Err, R>;
}

/** What `implement` returns, with the ability that its layer provides. */
export interface NamedImplementation<
  Name extends string,
  Err,
  R,
> extends AbilityImplementation<Err, R> {
  readonly layer: Layer.Layer<AbilityKey<Name>, Err, R>;
  readonly bound: Effect.Effect<BoundAbility, never, AbilityKey<Name>>;
}

/**
 * Whether a value of unknown origin comes from `implement`. It cannot tell which
 * services the ability needs: if one is missing, the ability does not start.
 */
export const isImplementation = (
  value: unknown,
): value is AbilityImplementation<never, never> =>
  Predicate.hasProperty(value, Implementation);

export type AbilityHandler<
  I extends Fields,
  O extends Fields,
  E extends ReadonlyArray<Schema.Top>,
  Own extends [] | [unknown] = [],
> = (
  input: Schema.Struct<I>["Type"],
  ...own: Own
) => Effect.Effect<Schema.Struct<O>["Type"], E[number]["Type"]>;

/** An implementation gets only the state and secrets that it declares. */
type Own<S extends Fields, K extends SecretDeclarations> = ([S] extends [never]
  ? unknown
  : AbilityState<Schema.Struct<S>["Type"]>) &
  ([K] extends [never] ? unknown : { readonly secrets: AbilitySecrets<K> });

type Behaviour<
  I extends Fields,
  O extends Fields,
  E extends ReadonlyArray<Schema.Top>,
  S extends Fields,
  K extends SecretDeclarations,
> = [S | K] extends [never]
  ? AbilityHandler<I, O, E>
  : AbilityHandler<I, O, E, [own: Own<S, K>]>;

const KEY_PREFIX = "suco/abilities/";
/**
 * How many contracts this program declared. A Cloudflare Worker cannot make a
 * random ID while it loads, so a key has this number. It is on `globalThis`,
 * because a program can load two copies of Suco.
 */
const DECLARED = Symbol.for("suco/ability/declared");
const nextNumber = () => {
  const before: unknown = Reflect.get(globalThis, DECLARED);
  const number = typeof before === "number" ? before + 1 : 1;
  Reflect.set(globalThis, DECLARED, number);
  return number;
};

/** Hide every ability in the context, except `visible`. */
const showOnly =
  (visible: ReadonlyArray<AbilityContract>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) => {
    const keys = new Set(visible.map(({ key }) => key));
    return effect.pipe(
      Effect.updateContext((context: Context.Context<R>) =>
        Context.makeUnsafe<R>(
          new Map(
            [...context.mapUnsafe].filter(
              ([key]) => !key.startsWith(KEY_PREFIX) || keys.has(key),
            ),
          ),
        ),
      ),
    );
  };

/**
 * Effect ends a fiber at once if its code gives a value that is not an effect, and then nothing
 * reports it. In a fiber of its own, an ability cannot end its caller like that.
 */
const inOwnFiber = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.raceAllFirst([effect]);

/** `Schema.Struct({})` accepts any value, so no fields means a closed object. */
function structOf<F extends PureFields>(
  fields: F,
): Schema.Codec<Schema.Struct<F>["Type"], Schema.Struct<F>["Encoded"]>;
function structOf(fields: PureFields): Schema.Top {
  return Object.keys(fields).length === 0
    ? Schema.Record(Schema.String, Schema.Never)
    : Schema.Struct(fields);
}

type AbilityNamesIn<R> = R extends AbilityKey<infer Name> ? Name : never;

/**
 * Resolves to an unsatisfiable type that names each ability `uses` gets wrong.
 * `implement` enforces the same rule at run time.
 */
type MatchesUses<
  R,
  Uses extends ReadonlyArray<AnyAbility>,
  Used = AbilityNamesIn<R>,
  Declared = Uses[number]["contract"]["name"],
> = [Used, Declared] extends [Declared, Used]
  ? unknown
  : {
      readonly "add to `uses`": Exclude<Used, Declared>;
      readonly "remove from `uses`": Exclude<Declared, Used>;
    };

/**
 * What `Ability` returns, for a class that extends it. It has a name so that
 * TypeScript can write the types of an ability in a file.
 */
export interface DeclaredAbility<
  Name extends string,
  I extends PureFields,
  O extends PureFields,
  E extends ReadonlyArray<TaggedError>,
  Uses extends ReadonlyArray<AnyAbility>,
  S extends PureFields,
  K extends SecretDeclarations,
> extends Context.ServiceClass<
  AbilityKey<Name>,
  string,
  AbilityHandler<I, O, E>
> {
  readonly contract: AbilityContract<
    Name,
    Schema.Codec<Schema.Struct<I>["Type"], Schema.Struct<I>["Encoded"]>,
    Schema.Codec<Schema.Struct<O>["Type"], Schema.Struct<O>["Encoded"]>,
    Schema.Codec<E[number]["Type"], unknown>
  >;
  /** The same as `yield*` on the class. */
  readonly handler: Effect.Effect<
    AbilityHandler<I, O, E>,
    never,
    AbilityKey<Name>
  >;
  /** Give the ability its behaviour. */
  readonly implement: <Err, R>(
    build: Effect.Effect<Behaviour<I, O, E, S, K>, Err, R> &
      MatchesUses<R, Uses>,
  ) => NamedImplementation<Name, Err, Exclude<R | RunLog, Scope.Scope>>;
  /** @deprecated Its name is `implement` now. A later version does not have this one. */
  readonly live: DeclaredAbility<Name, I, O, E, Uses, S, K>["implement"];
}

const SEVERITY: Readonly<Record<AbilityEffect, number>> = {
  reads: 0,
  writes: 1,
  destroys: 2,
};

const strongest = (
  own: AbilityEffect,
  uses: ReadonlyArray<AbilityContract>,
): AbilityEffect =>
  uses.reduce<AbilityEffect>(
    (worst, { effect }) =>
      SEVERITY[effect] > SEVERITY[worst] ? effect : worst,
    own,
  );

/**
 * Declare an ability: a capability with a Schema for what it takes, what it
 * returns and how it fails. `implement` adds the code. An ability that calls other
 * abilities resolves them with `yield*` in `implement`, and lists them in `uses`.
 */
export const Ability = <
  const Name extends string,
  // Suco takes `_suco` for itself, beside the input of each ability.
  const I extends PureFields & { readonly _suco?: never },
  const O extends PureFields,
  const E extends ReadonlyArray<TaggedError> = readonly [],
  const Uses extends ReadonlyArray<AnyAbility> = readonly [],
  S extends PureFields = never,
  const K extends SecretDeclarations = never,
>(
  name: Name,
  options: {
    readonly description: string;
    readonly effect: AbilityEffect;
    readonly input: I;
    readonly output: O;
    readonly errors?: E;
    readonly uses?: Uses;
    /**
     * What the ability remembers between calls. Each project has its own, unless
     * `scope` is `user`. Do not keep secrets here: it is stored as plain text.
     */
    readonly state?: {
      readonly fields: S;
      readonly initial: Schema.Struct<S>["Type"];
      readonly scope?: StateScope;
    };
    /**
     * How many of its latest results Suco keeps for each project, with the input
     * of each. `read-results` reads them. They are stored as plain text.
     */
    readonly keepResults?: number;
    /**
     * The secrets that the ability needs, and what each is, as in
     * `{ LINEAR_API_KEY: "a personal API key of Linear" }`.
     */
    readonly secrets?: K;
    /** Only for `SecretReader`. */
    readonly scheme?: string;
  },
): DeclaredAbility<Name, I, O, E, Uses, S, K> => {
  const input = structOf(options.input);
  const output = structOf(options.output);
  const errors = options.errors ?? [];
  const error: Schema.Codec<E[number]["Type"], unknown> = Schema.Union(errors);
  const uses = (options.uses ?? []).map((used) => used.contract);
  const state = options.state && {
    schema: Schema.Struct(options.state.fields),
    initial: options.state.initial,
    scope: options.state.scope ?? "project",
  };
  const key = `${KEY_PREFIX}${name}/${String(nextNumber())}`;
  const contract = {
    name,
    key,
    description: options.description,
    // An ability that remembers something writes it.
    effect: strongest(
      options.state === undefined || options.effect === "destroys"
        ? options.effect
        : "writes",
      uses,
    ),
    uses,
    input,
    output,
    errors,
    error,
    state: Option.fromUndefinedOr(state),
    keepResults: options.keepResults ?? 0,
    secrets: Object.assign(
      {},
      ...uses.map((used) => used.secrets),
      options.secrets,
    ),
    scheme: Option.fromUndefinedOr(options.scheme),
  } satisfies AbilityContract<Name>;

  const Tag = Context.Service<AbilityKey<Name>, AbilityHandler<I, O, E>>()(key);

  const checkInput = Schema.decodeUnknownEffect(Schema.toType(input));
  const checkOutput = unlessHidden(
    output,
    keepFields(Schema.decodeUnknownEffect(Schema.toType(output))),
  );
  // Decoding accepts an error class instance without a look at its fields.
  const encodeStrictly = Schema.encodeUnknownEffect(error);
  const checkError = unlessHidden(error, (failure) =>
    encodeStrictly(failure).pipe(Effect.as(failure)),
  );

  // A misspelt optional field would have no effect, and nobody would notice.
  const decodeInput = Schema.decodeUnknownEffect(Schema.toCodecJson(input), {
    onExcessProperty: "error",
    errors: "all",
  });
  const encodeInput = Schema.encodeUnknownEffect(checkedBefore(input));
  const encodeOutput = Schema.encodeUnknownEffect(checkedBefore(output));
  const encodeError = Schema.encodeUnknownEffect(checkedBefore(error));

  const boundAs = Effect.fnUntraced(function* (name: string) {
    const handler = yield* Tag;
    const states = yield* AbilityStates;
    const ability: BoundAbility = {
      contract: { ...contract, name },
      state: Option.map(contract.state, ({ scope }) => {
        const { read, modify } = states.slot(name, scope);
        return {
          scope,
          stored: read,
          clear: modify(() => Effect.succeed([undefined, Option.none()])),
        };
      }),
      results: resultsOf(states, name),
      invoke: Effect.fnUntraced(function* (json) {
        const value = yield* decodeInput(json).pipe(
          Effect.mapError(({ message }) =>
            InvalidAbilityInput.make({ ability: name, issue: message }),
          ),
        );
        const result = yield* Effect.result(handler(value));
        if (Result.isFailure(result)) {
          const error = yield* encodeError(result.failure).pipe(Effect.orDie);
          return yield* AbilityFailed.make({ ability: name, error });
        }
        return yield* encodeOutput(result.success).pipe(Effect.orDie);
      }),
    };
    return ability;
  });

  return class extends Tag {
    static readonly contract = contract;
    static readonly handler = Tag;

    static implement<Err, R>(
      this: void,
      build: Effect.Effect<Behaviour<I, O, E, S, K>, Err, R> &
        MatchesUses<R, Uses>,
    ) {
      const layerAs = Effect.fnUntraced(function* (name: string) {
        const violation =
          (part: "input" | "output" | "error") => (cause: Schema.SchemaError) =>
            Effect.die(
              AbilityContractViolation.make({
                ability: name,
                part,
                issue: cause.message,
              }),
            );
        const log = yield* RunLog;
        const states = yield* AbilityStates;
        const { keep, last } = resultsOf(states, name);
        // An ability gets the abilities in its `uses` here, and no others. A
        // call hides the abilities of the caller, which are in its context.
        const handler = yield* build.pipe(showOnly(uses), inOwnFiber);
        const secrets = secretsFor<K>(yield* readSecrets(options.secrets));
        // Its own input can have a secret of an ability that it uses.
        const hide = hideDeclared(yield* readSecrets(contract.secrets));
        const hideInInput = hide(input);
        const hideInOutput = hide(output);
        // Most of its text is of another program or service, which can print any secret.
        const hideInError = hide(error, hideSecrets);
        const own = { ...connectState(states, name, state), secrets };
        /** The work is done, so it is not an error if Suco cannot keep the result. */
        const keepResult = (
          given: Schema.Struct<I>["Type"],
          result: Schema.Struct<O>["Type"],
        ) =>
          contract.keepResults >= 1
            ? Effect.gen(function* () {
                const { value, intact } = yield* hideInInput(given);
                return {
                  input: yield* encodeInput(value),
                  inputIntact: intact,
                  output: yield* encodeOutput(result),
                };
              }).pipe(
                Effect.mapError(({ message }) =>
                  StateUnavailable.make({ ability: name, reason: message }),
                ),
                Effect.flatMap((kept) => keep(kept, contract.keepResults)),
                Effect.catch(({ reason }) =>
                  Effect.logWarning(`A result of ${name} is not kept`, reason),
                ),
              )
            : Effect.void;
        return Tag.of((value) =>
          log
            .record(
              name,
              checkInput(value).pipe(
                Effect.catch(violation("input")),
                // Pass on `value` and not the checked copy, which does not have a field that only a
                // later member of a union has.
                Effect.andThen(
                  Effect.suspend(() => handler(value, own)).pipe(
                    Effect.provideService(
                      LastResult,
                      contract.keepResults < 1
                        ? Effect.succeedNone
                        : encodeInput(value).pipe(
                            Effect.catch(violation("input")),
                            Effect.flatMap(last),
                          ),
                    ),
                    showOnly([]),
                    inOwnFiber,
                  ),
                ),
                Effect.catch((failure) =>
                  checkError(failure).pipe(
                    Effect.andThen(hideInError(failure)),
                    Effect.map(({ value: hidden }) => hidden),
                    Effect.catch(violation("error")),
                    Effect.flatMap(Effect.fail),
                  ),
                ),
                Effect.flatMap((result) =>
                  checkOutput(result).pipe(
                    Effect.flatMap(hideInOutput),
                    Effect.map(({ value: hidden }) => hidden),
                    Effect.catch(violation("output")),
                  ),
                ),
                Effect.tap((result) => keepResult(value, result)),
              ),
            )
            .pipe(
              // OpenTelemetry has these names for the tools of an agent.
              Effect.withSpan(`execute_tool ${name}`, {
                attributes: {
                  "gen_ai.operation.name": "execute_tool",
                  "gen_ai.tool.name": name,
                  "suco.ability.effect": contract.effect,
                },
              }),
            ),
        );
      });
      const named = (known: string) => ({
        [Implementation]: true as const,
        contract: { ...contract, name: known },
        layer: Layer.effect(Tag, layerAs(known)),
        bound: boundAs(known),
        withName: (
          other: string,
        ): AbilityImplementation<Err, Exclude<R | RunLog, Scope.Scope>> =>
          named(other),
      });
      return named(name);
    }

    static readonly live = this.implement;
  };
};
