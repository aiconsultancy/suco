import {
  Cause,
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";
import {
  type AbilityContract,
  type BoundAbility,
  type AbilityImplementation,
  type AbilityKey,
  AbilityName,
  AbilityReference,
  SecretNotRead,
} from "../../ability/index.ts";
import {
  isScheme,
  makeSecretReaders,
  SecretReaders,
} from "../../ability/service.ts";
import { AbilityRejected } from "../errors.ts";

/** How long an optional ability can take to start. */
const PATIENCE = "5 seconds";

const isAbilityName = Schema.is(AbilityName);

const leaveOut = (name: string, reason: unknown) =>
  Effect.logWarning(`The ability ${name} is left out`, reason);

const decodeRead = Schema.decodeUnknownEffect(
  Schema.Struct({ secret: Schema.String }),
);
const decodeNotRead = Schema.decodeUnknownOption(SecretNotRead);

/** Read an address with `reader`. The user can have added its code. */
const readWith = ({ contract, invoke }: BoundAbility) => {
  const notCorrect = SecretNotRead.make({
    reason: `${contract.name} is not a correct secret reader`,
  });
  return (address: string) =>
    invoke({ address }).pipe(
      Effect.flatMap(decodeRead),
      Effect.map(({ secret }) => secret),
      Effect.mapError((error) =>
        error._tag === "AbilityFailed"
          ? Option.getOrElse(decodeNotRead(error.error), () => notCorrect)
          : notCorrect,
      ),
      // The message of a crash can contain the secret.
      Effect.catchDefect(() => notCorrect),
    );
};

const isReader = ({ contract }: { readonly contract: AbilityContract }) =>
  Option.isSome(contract.scheme);
const isNoReader = Predicate.not(isReader);
const decodeReference = Schema.decodeOption(AbilityReference);
/** Whether agents and people can call it by its name. */
export const isOffered = ({
  contract,
}: {
  readonly contract: AbilityContract;
}) => Option.isSome(decodeReference(contract.name));

/**
 * Start each ability after the abilities it uses. A problem with one of
 * `optional` leaves out only that ability and those that use it.
 */
export const assemble = Effect.fnUntraced(function* <Err, R>(
  implementations: ReadonlyArray<
    AbilityImplementation<Err, R | AbilityKey<string>>
  >,
  optional: ReadonlyArray<AbilityImplementation<never, R | AbilityKey<string>>>,
) {
  const scope = yield* Effect.scope;
  // Abilities of one provider get the same clients.
  const memoMap = yield* Layer.makeMemoMap;
  let started = Context.makeUnsafe<AbilityKey<string>>(new Map());
  const usable = new Map<string, AbilityContract>();
  const start = Effect.fnUntraced(function* <E2, R2>({
    layer,
    bound,
  }: AbilityImplementation<E2, R2 | AbilityKey<string>>) {
    const own = yield* Layer.buildWithMemoMap(layer, memoMap, scope).pipe(
      Effect.provideContext(started),
    );
    started = Context.merge(started, own);
    const { contract, ...ability } = yield* Effect.provideContext(
      bound,
      started,
    );
    // A contract knows the abilities that it uses without their namespace.
    const uses = contract.uses.map((used) => usable.get(used.key) ?? used);
    const known: AbilityContract = { ...contract, uses };
    usable.set(known.key, known);
    abilities.push({ ...ability, contract: known });
  });

  const abilities: BoundAbility[] = [];
  const names = new Set<string>();
  const reserved = new Set(
    implementations.map(({ contract }) => contract.name),
  );
  const keys = new Set<string>();
  // The first ability with a name counts, also if it does not start.
  const register = Effect.fnUntraced(function* (
    items: typeof implementations,
    required: boolean,
  ) {
    const waiting = new Set<(typeof items)[number]>();
    const reject = (ability: string, reason: string) =>
      required
        ? Effect.fail(AbilityRejected.make({ ability, reason }))
        : leaveOut(ability, reason);
    for (const item of items) {
      const { name, key } = item.contract;
      if (name === "code") {
        yield* reject(name, "Suco reserves code for JavaScript programs");
      } else if (required && !isAbilityName(name)) {
        yield* reject(name, "The name is not kebab-case");
      } else if (names.has(name) || (!required && reserved.has(name))) {
        yield* reject(name, "Another ability has this name");
      } else {
        names.add(name);
        // Abilities that use this contract would get the last implementation of it.
        if (!required && keys.has(key)) {
          yield* reject(name, "Another ability has this contract");
        } else {
          keys.add(key);
          waiting.add(item);
        }
      }
    }
    while (waiting.size > 0) {
      const ready = [...waiting].filter(({ contract }) =>
        contract.uses.every((used) => usable.has(used.key)),
      );
      if (ready.length === 0) {
        for (const { contract } of waiting) {
          const missing = contract.uses.filter(({ key }) => !usable.has(key));
          yield* reject(
            contract.name,
            `It uses ${missing.map(({ name }) => name).join(", ")}, which is not available or is part of a cycle`,
          );
        }
        return;
      }
      for (const item of ready) {
        waiting.delete(item);
        yield* required
          ? start(item)
          : start(item).pipe(
              Effect.timeout(PATIENCE),
              Effect.catchCauseIf(
                (cause) => !Cause.hasInterruptsOnly(cause),
                (cause) => leaveOut(item.contract.name, cause),
              ),
            );
      }
    }
  });
  // The readers start first, because the other abilities need the secrets that they read. Agents
  // and other abilities cannot call a reader, because a secret must not be a result.
  yield* register(implementations.filter(isReader), true);
  yield* register(optional.filter(Predicate.and(isReader, isOffered)), false);
  const readers = new Map<string, ReturnType<typeof readWith>>();
  for (const reader of abilities.splice(0)) {
    const scheme = Option.getOrElse(reader.contract.scheme, () => "");
    if (!isScheme(scheme)) {
      yield* leaveOut(reader.contract.name, "Its scheme is not a-z and 0-9");
    } else if (readers.has(scheme)) {
      yield* leaveOut(reader.contract.name, `Another one reads ${scheme}://`);
    } else {
      readers.set(scheme, readWith(reader));
    }
  }
  usable.clear();
  started = Context.makeUnsafe(new Map());
  const secretReaders = yield* makeSecretReaders(readers);

  yield* Effect.gen(function* () {
    yield* register(implementations.filter(isNoReader), true);
    yield* register(optional.filter(isNoReader), false);
  }).pipe(Effect.provideService(SecretReaders, secretReaders));
  return abilities;
});
