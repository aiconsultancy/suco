import {
  Config,
  Effect,
  Equal,
  Option,
  Record,
  Redacted,
  Result,
  Schema,
} from "effect";
import { SecretMissing } from "../errors.ts";
import { checkedBefore } from "./json.ts";
import { SecretReaders } from "./readers.ts";

/** The secrets that a contract declares: the name of each, and what it is. */
export type SecretDeclarations = Readonly<Record<string, string>>;

/** The secrets of an ability. One that is not set fails when it is used. */
export type AbilitySecrets<Declared extends SecretDeclarations> = {
  readonly [Name in keyof Declared]: Effect.Effect<
    Redacted.Redacted,
    SecretMissing
  >;
};

/** The secret, or none if the user did not set it. It fails if Suco cannot read what is set. */
export const ifSet = (
  secret: Effect.Effect<Redacted.Redacted, SecretMissing>,
): Effect.Effect<Option.Option<Redacted.Redacted>, SecretMissing> =>
  Effect.asSome(secret).pipe(
    Effect.catchIf(
      ({ isSet }) => !isSet,
      () => Effect.succeedNone,
    ),
  );

/** What Suco knows of a declared secret. */
interface DeclaredSecret {
  readonly use: Effect.Effect<Redacted.Redacted, SecretMissing>;
  /** Its values so far, also earlier ones. This never starts a read. */
  readonly known: Effect.Effect<ReadonlyArray<Redacted.Redacted>>;
}

/** What Suco puts in the place of a secret. */
const HIDDEN = "<redacted>";

/**
 * Do `check`, but accept a value that only breaks rules and has a hidden secret in it. An ability
 * that this one uses has hidden that secret.
 */
export const unlessHidden = <A, Encoded, E>(
  schema: Schema.Codec<A, Encoded>,
  check: (value: A) => Effect.Effect<A, E>,
) => {
  const encode = Schema.encodeEffect(
    Schema.fromJsonString(checkedBefore(schema)),
  );
  return (value: A) =>
    check(value).pipe(
      Effect.catch((issue) =>
        encode(value).pipe(
          Effect.filterOrFail((text) => text.includes(HIDDEN)),
          Effect.mapBoth({ onFailure: () => issue, onSuccess: () => value }),
        ),
      ),
    );
};

/** A shorter value can be a part of texts that have nothing to do with the secret. */
const SHORTEST_HIDDEN = 8;

/**
 * Read a secret now. If it is not set, fail when the ability uses it. A secret at an address, such
 * as `op://vault/item/field`, is not read now, but when the ability uses it, because the user may
 * have to confirm that.
 */
const readSecret = Effect.fnUntraced(function* (
  secret: string,
  description: string,
) {
  const unreadable = (reason: string) =>
    SecretMissing.make({
      secret,
      isSet: true,
      reason: `${secret} cannot be read${reason}`,
    });
  const given = yield* Config.Redacted(secret).pipe(
    Config.option,
    Effect.mapError(({ message }) => unreadable(`: ${message}`)),
    Effect.flatMap((value) =>
      Effect.fromOption(value, () =>
        SecretMissing.make({
          secret,
          isSet: false,
          reason: `${secret} is not set. It is ${description}`,
        }),
      ),
    ),
    Effect.result,
  );
  const { find } = yield* SecretReaders;
  const known = Result.getSuccess(given);
  return known.pipe(
    Option.map(Redacted.value),
    Option.flatMap((address) =>
      find(address).pipe(
        Option.map(({ read, known: seen }): DeclaredSecret => ({
          use: Effect.mapError(read, ({ reason }) =>
            unreadable(` from ${address}: ${reason}`),
          ),
          known: seen,
        })),
      ),
    ),
    Option.getOrElse((): DeclaredSecret => ({
      use: Effect.fromResult(given),
      known: known.pipe(Option.toArray, Effect.succeed),
    })),
  );
});

/**
 * Read the secrets of a contract from the `ConfigProvider`. An ability does this
 * when it starts, because Alchemy gives a Worker only what it reads at that time.
 */
export const readSecrets = (declared: SecretDeclarations = {}) =>
  Effect.all(
    Record.map(declared, (description, name) => readSecret(name, description)),
  );

/** What the code of an ability gets, for the secrets that it declares itself. */
export function secretsFor<Declared extends SecretDeclarations>(
  secrets: Readonly<Record<string, DeclaredSecret>>,
): AbilitySecrets<Declared>;
export function secretsFor(secrets: Readonly<Record<string, DeclaredSecret>>) {
  return Record.map(secrets, ({ use }) => use);
}

const replaceIn = (json: unknown, texts: ReadonlyArray<string>): unknown => {
  if (typeof json === "string") {
    return texts.reduce(
      (text, secret) => text.replaceAll(secret, HIDDEN),
      json,
    );
  }
  if (Array.isArray(json)) {
    return json.map((item) => replaceIn(item, texts));
  }
  return typeof json === "object" && json !== null
    ? Object.fromEntries(
        Object.entries(json).map(([key, value]) => [
          replaceIn(key, texts),
          replaceIn(value, texts),
        ]),
      )
    : json;
};

/** Make functions that remove the values of `secrets` from what an ability gives. */
export const hideSecrets = (
  secrets: Readonly<Record<string, DeclaredSecret>>,
) => {
  const readTexts = Effect.forEach(
    Object.values(secrets),
    ({ known }) => known,
  ).pipe(
    Effect.map((values) =>
      values
        .flat()
        .map(Redacted.value)
        .filter((text) => text.length >= SHORTEST_HIDDEN)
        // One value can be a part of another, so the longest goes first.
        .toSorted((a, b) => b.length - a.length),
    ),
  );

  return <A, Encoded>(schema: Schema.Codec<A, Encoded>) => {
    const codec = checkedBefore(schema);
    const encode = Schema.encodeEffect(codec);
    const decode = Schema.decodeUnknownEffect(codec);
    return Effect.fnUntraced(function* (value: A) {
      const texts = yield* readTexts;
      if (texts.length === 0) {
        return value;
      }
      const json = yield* encode(value);
      const hidden = replaceIn(json, texts);
      // Decoding would lose what is not in the Schema, such as a `cause`.
      return Equal.equals(hidden, json) ? value : yield* decode(hidden);
    });
  };
};
