import {
  Cache,
  Context,
  type Duration,
  Effect,
  Exit,
  Option,
  Redacted,
  Ref,
} from "effect";
import { SecretNotRead } from "../errors.ts";

/** A person can have to say yes first, for example with a fingerprint. */
const PATIENCE: Duration.Input = "1 minute";
/** Suco can run for days as a server, and a secret can change. */
const FRESH: Duration.Input = "5 minutes";
const MOST = 1000;

/** The kind of an address can say more after a `+`, as in `ref+vault://`. */
export const isScheme = (text: string) => /^[a-z][a-z0-9]*$/u.test(text);
const ADDRESS = /^([a-z][a-z0-9]*)(?:\+[a-z0-9.-]+)?:\/\//u;

/** A secret that the user keeps in another place, such as 1Password. */
interface SecretAtAddress {
  readonly read: Effect.Effect<Redacted.Redacted, SecretNotRead>;
  /**
   * What has been read here so far. To hide a secret must not read it. When it changes, a call that
   * began before still has the one of before.
   */
  readonly known: Effect.Effect<ReadonlyArray<Redacted.Redacted>>;
}

/** Get the text at an address, such as `op://vault/item/field`. */
type ReadAddress = (address: string) => Effect.Effect<string, SecretNotRead>;

/**
 * What reads secrets at an address. Only what the user sets as a secret is looked up here, and
 * never a value that an ability gets.
 */
export class SecretReaders extends Context.Reference<{
  /** None if `text` is no address, or nothing reads its kind. Then it is the secret itself. */
  readonly find: (text: string) => Option.Option<SecretAtAddress>;
}>("suco/packages/core/src/ability/internal/readers/SecretReaders", {
  defaultValue: () => ({ find: () => Option.none() }),
}) {}

/** Put `readers` together, by the scheme of the addresses that each of them reads. */
export const makeSecretReaders = Effect.fnUntraced(function* (
  readers: ReadonlyMap<string, ReadAddress>,
) {
  const known = yield* Ref.make<
    ReadonlyMap<string, ReadonlyArray<Redacted.Redacted>>
  >(new Map());
  const readerOf = (address: string) =>
    readers.get(ADDRESS.exec(address)?.[1] ?? "");

  const lookup = Effect.fnUntraced(function* (address: string) {
    const read = readerOf(address);
    if (read === undefined) {
      return yield* SecretNotRead.make({ reason: "nothing reads it" });
    }
    const text = yield* read(address).pipe(
      Effect.timeoutOrElse({
        duration: PATIENCE,
        orElse: () =>
          SecretNotRead.make({ reason: `no answer in ${PATIENCE}` }),
      }),
    );
    if (text === "") {
      return yield* SecretNotRead.make({ reason: "it is empty" });
    }
    const secret = Redacted.make(text);
    yield* Ref.update(known, (all) => {
      const before = all.get(address) ?? [];
      return before.some((one) => Redacted.value(one) === text)
        ? all
        : new Map(all).set(address, [...before, secret]);
    });
    return secret;
  });
  const cache = yield* Cache.makeWith(lookup, {
    capacity: MOST,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? FRESH : 0),
  });

  return SecretReaders.of({
    find: (address) =>
      readerOf(address) === undefined
        ? Option.none()
        : Option.some({
            read: Cache.get(cache, address),
            known: Ref.get(known).pipe(
              Effect.map((all) => all.get(address) ?? []),
            ),
          }),
  });
});
