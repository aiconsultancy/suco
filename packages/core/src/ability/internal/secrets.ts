import {
  Config,
  Effect,
  Equal,
  Option,
  Record,
  Redacted,
  Schema,
  SchemaGetter,
  SchemaParser,
} from "effect";
import { SecretMissing } from "../errors.ts";

/** The secrets that a contract declares: the name of each, and what it is. */
export type SecretDeclarations = Readonly<Record<string, string>>;

/** The secrets of an ability. One that is not set fails when it is used. */
export type AbilitySecrets<Declared extends SecretDeclarations> = {
  readonly [Name in keyof Declared]: Effect.Effect<
    Redacted.Redacted,
    SecretMissing
  >;
};

/**
 * The JSON of a value that was checked before its secrets were hidden. A text with
 * `<redacted>` in it can break a rule of its field, and that is no fault.
 */
export const checkedBefore = <A, Encoded>(
  schema: Schema.Codec<A, Encoded>,
): Schema.Codec<A, Schema.Json> => {
  const codec = Schema.toCodecJson(schema);
  const options = { disableChecks: true };
  return Schema.Json.pipe(
    Schema.decodeTo(
      Schema.declare((_value): _value is A => true),
      {
        decode: SchemaGetter.transformEffect(
          SchemaParser.decodeEffect(codec, options),
        ),
        encode: SchemaGetter.transformEffect(
          SchemaParser.encodeEffect(codec, options),
        ),
      },
    ),
  );
};

/** What is in place of a secret. */
const HIDDEN = "<redacted>";

/**
 * Do `check`, but let a value pass that breaks only rules, and has a hidden secret in it: an
 * ability that this one uses has hidden it.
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

/** A shorter one can be a part of texts that have nothing to do with it. */
const SHORTEST_HIDDEN = 8;

/** Read a secret now. If there is none, fail when it is used. */
const readSecret = (secret: string, description: string) => {
  const missing = (reason: string) => SecretMissing.make({ secret, reason });
  return Config.Redacted(secret).pipe(
    Config.option,
    Effect.mapError(({ message }) =>
      missing(`${secret} cannot be read: ${message}`),
    ),
    Effect.flatMap((value) =>
      Effect.fromOption(value, () =>
        missing(`${secret} is not set. It is ${description}`),
      ),
    ),
    Effect.result,
    Effect.map(Effect.fromResult),
  );
};

/**
 * Read the secrets of a contract from the `ConfigProvider`. An ability does this
 * when it starts, because Alchemy gives a Worker only what it reads at that time.
 */
export function readSecrets<const Declared extends SecretDeclarations>(
  declared: Declared | undefined,
): Effect.Effect<AbilitySecrets<Declared>>;
export function readSecrets(declared: SecretDeclarations = {}) {
  return Effect.all(
    Record.map(declared, (description, name) => readSecret(name, description)),
  );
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
export const hideSecrets = Effect.fnUntraced(function* (
  secrets: AbilitySecrets<SecretDeclarations>,
) {
  const values = yield* Effect.forEach(Object.values(secrets), Effect.option);
  const texts = values
    .flatMap((value) => Option.toArray(value).map(Redacted.value))
    .filter((text) => text.length >= SHORTEST_HIDDEN)
    // One can be a part of another.
    .sort((a, b) => b.length - a.length);

  return <A, Encoded>(schema: Schema.Codec<A, Encoded>) => {
    const codec = checkedBefore(schema);
    const encode = Schema.encodeEffect(codec);
    const decode = Schema.decodeUnknownEffect(codec);
    return (value: A) =>
      texts.length === 0
        ? Effect.succeed(value)
        : encode(value).pipe(
            Effect.flatMap((json) => {
              const hidden = replaceIn(json, texts);
              // Decoding would lose what is not in the Schema, such as a `cause`.
              return Equal.equals(hidden, json)
                ? Effect.succeed(value)
                : decode(hidden);
            }),
          );
  };
});
