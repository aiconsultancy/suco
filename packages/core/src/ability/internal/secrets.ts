import {
  Config,
  Effect,
  Equal,
  flow,
  Formatter,
  identity,
  Option,
  Record,
  Redacted,
  Result,
  Schema,
} from "effect";
import { Base64 } from "effect/encoding";
import { withoutColours } from "../../hide/index.ts";
import { SecretMissing } from "../errors.ts";
import { checkedBefore } from "./json.ts";
import { SecretReaders } from "./readers.ts";

const { raw } = String;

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
) =>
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
/** The same, and what `suco/hide` puts there. */
const IS_HIDDEN = /<(?:redacted|hidden|token|key)>/u;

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
          Effect.filterOrFail((text) => IS_HIDDEN.test(text)),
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
  const missing = (isSet: boolean, reason: string) =>
    SecretMissing.make({ secret, isSet, reason });
  const given = yield* Config.Redacted(secret).pipe(
    Config.option,
    Effect.mapError(({ message }) =>
      missing(true, `${secret} cannot be read: ${message}`),
    ),
    Effect.flatMap((value) =>
      Effect.fromOption(value, () =>
        missing(false, `${secret} is not set. It is ${description}`),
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
            missing(true, `${secret} at ${address} cannot be read: ${reason}`),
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

/** The numbers of a character, as in `%c3%b6` and `\u00f6`. Some programs write them with capital letters. */
const codesOf = (numbers: Iterable<number>, before: string, digits: number) =>
  Array.from(numbers, (number) => {
    const code = number.toString(16).padStart(digits, "0");
    return `${before}(?:${code}|${code.toUpperCase()})`;
  }).join("");
/** The text as a part of a JSON. */
const inJson = (text: string) => Formatter.formatJson(text).slice(1, -1);

/** A larger pattern can be too much for JavaScript, and nobody puts so long a secret into an address. */
const LONGEST_IN_PATTERN = 1000;
/**
 * What finds a secret as it is, in an address and in JSON. Each program has its own list of the characters that
 * it writes as a code, so each can be one or not.
 */
const findersOf = (secret: string): ReadonlyArray<string | RegExp> => {
  if (secret.length > LONGEST_IN_PATTERN) {
    return [secret, inJson(secret)];
  }
  const patternOf = (formsOf: (one: string) => ReadonlyArray<string>) =>
    Array.from(secret, (one) =>
      /\w/u.test(one) ? one : `(?:${formsOf(one).join("|")})`,
    ).join("");
  const address = patternOf((one) => [
    RegExp.escape(one),
    codesOf(new TextEncoder().encode(one), "%", 2),
    ...(one === " " ? [raw`\+`] : []),
    // Some programs also write the address into a JSON in this way.
    ...(one === "/" ? [raw`\\/`] : []),
  ]);
  const json = patternOf((one) => [
    RegExp.escape(inJson(one)),
    codesOf(
      Array.from({ length: one.length }, (_, at) => one.charCodeAt(at)),
      raw`\\u`,
      4,
    ),
    ...(one === "/" ? [raw`\\/`] : []),
  ]);
  return [new RegExp(`${address}|${json}`, "gu")];
};

/**
 * A secret in Base64. What is before it, as in `user:secret`, moves its letters, so there are three forms. The
 * first and the last letter can also have a part of what is beside the secret, so they are not here.
 */
const inBase64 = (secret: string) =>
  [0, 1, 2].map((before) =>
    Base64.encode(`${" ".repeat(before)}${secret}`)
      .replace(/.=*$/u, "")
      .slice(before && before + 1),
  );
/** In an address and in JSON, some letters of Base64 can be others. */
const WORD = /(?:[\w+/-]+|%2[BF]|\\u002[BF]|\\\/)+(?:=|%3D|\\u003D)*/giu;
const plainBase64 = (text: string) =>
  text
    .replaceAll(/-|%2B|\\u002B/giu, "+")
    .replaceAll(/_|%2F|\\u002F|\\\//giu, "/");

/** Make a function that hides these secrets in a text. */
const makeHide = (
  secrets: ReadonlyArray<string>,
  encoded = secrets.flatMap(inBase64),
) => {
  const finders = secrets.flatMap(findersOf);
  const hasEncoded = (text: string) => {
    const plain = plainBase64(text);
    return encoded.some((one) => plain.includes(one));
  };
  const hide = (text: string) => {
    const rest = finders.reduce<string>(
      (all, one) => all.replaceAll(one, HIDDEN),
      text,
    );
    // It hides all of the word, because its rest can be the user.
    return hasEncoded(rest)
      ? rest.replaceAll(WORD, (word) => (hasEncoded(word) ? HIDDEN : word))
      : rest;
  };
  return (text: string) => {
    const hidden = hide(text);
    // A colour can be in the middle of a secret. Without one, the colours stay.
    const plain = withoutColours(hidden);
    const again = hide(plain);
    return again === plain ? hidden : again;
  };
};

/**
 * Bytes are Base64 in a JSON, and must still be it after this. So it hides the secrets inside of them. A text that
 * is no Base64 goes through `change`.
 */
const makeHideInBytes = (
  secrets: ReadonlyArray<string>,
  change: (text: string) => string,
) => {
  // The bytes say if a secret is in them. The Base64 of another text can look nearly the same.
  const hide = makeHide(secrets, []);
  // `atob` gives a character for each byte.
  const hideBytes = makeHide(secrets.map((one) => atob(Base64.encode(one))));
  return (text: string) => {
    if (text.length % 4 !== 0 || !/^[A-Za-z\d+/]+={0,2}$/u.test(text)) {
      return change(text);
    }
    const bytes = atob(text);
    const hidden = hideBytes(bytes);
    return hidden === bytes ? hide(text) : btoa(hidden);
  };
};

/** Change each text in a JSON, also the names of its fields. */
const mapTexts = (json: unknown, change: (text: string) => string): unknown => {
  if (typeof json === "string") {
    return change(json);
  }
  if (Array.isArray(json)) {
    return json.map((item) => mapTexts(item, change));
  }
  return typeof json === "object" && json !== null
    ? Object.fromEntries(
        Object.entries(json).map(([key, value]) => [
          change(key),
          mapTexts(value, change),
        ]),
      )
    : json;
};

/**
 * Make functions that remove the values of `secrets` from what an ability gives. `alsoHide` changes each
 * text after that.
 */
export const hideDeclared = (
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

  return <A, Encoded>(
    schema: Schema.Codec<A, Encoded>,
    alsoHide: (text: string) => string = identity,
  ) => {
    const codec = checkedBefore(schema);
    const encode = Schema.encodeEffect(codec);
    const decode = Schema.decodeUnknownEffect(codec);
    return Effect.fnUntraced(function* (value: A) {
      const texts = yield* readTexts;
      const change =
        texts.length === 0 ? alsoHide : flow(makeHide(texts), alsoHide);
      if (change === identity) {
        return { value, intact: true };
      }
      const json = yield* encode(value);
      const hidden = mapTexts(json, change);
      // Decoding would lose what is not in the Schema, such as a `cause`.
      if (Equal.equals(hidden, json)) {
        return { value, intact: true };
      }
      const redacted = yield* decode(hidden).pipe(
        Effect.catch(() =>
          decode(mapTexts(json, makeHideInBytes(texts, change))),
        ),
      );
      return { value: redacted, intact: false };
    });
  };
};
