import { Array, Cause, Context, Effect, Layer, Schema } from "effect";
import {
  type AbilityContract,
  type AbilityImplementation,
  type AbilityKey,
  AbilityName,
} from "../../ability/index.ts";
import { AbilityRejected } from "../errors.ts";

/** How long an optional ability can take to start. */
const PATIENCE = "5 seconds";

const isAbilityName = Schema.is(AbilityName);

const reject = ({ name }: AbilityContract, reason: string) =>
  Effect.fail(AbilityRejected.make({ ability: name, reason }));

/** Put every ability after the abilities it uses. */
const inDependencyOrder = Effect.fnUntraced(function* <
  T extends { readonly contract: AbilityContract },
>(items: ReadonlyArray<T>) {
  const names = new Set<string>();
  for (const { contract } of items) {
    if (!isAbilityName(contract.name)) {
      return yield* reject(contract, "The name is not kebab-case.");
    }
    if (names.has(contract.name)) {
      return yield* reject(contract, "Another ability has this name.");
    }
    names.add(contract.name);
  }

  const placed = new Set<string>();
  const ordered: Array<T> = [];
  let waiting = items;
  while (Array.isReadonlyArrayNonEmpty(waiting)) {
    const ready = waiting.filter(({ contract }) =>
      contract.uses.every(({ key }) => placed.has(key)),
    );
    if (ready.length === 0) {
      const [{ contract }] = waiting;
      const missing = contract.uses.filter(({ key }) => !placed.has(key));
      return yield* reject(
        contract,
        `It uses ${missing.map((used) => used.name).join(", ")}, which is not registered or is part of a cycle.`,
      );
    }
    ordered.push(...ready);
    for (const { contract } of ready) {
      placed.add(contract.key);
    }
    waiting = waiting.filter(({ contract }) => !placed.has(contract.key));
  }
  return ordered;
});

/**
 * Start each ability after the abilities it uses. A problem with one of
 * `optional` leaves out only that ability and those that use it.
 */
export const assemble = Effect.fnUntraced(function* <Err, R>(
  implementations: ReadonlyArray<
    AbilityImplementation<Err, R | AbilityKey<string>>
  >,
  optional: ReadonlyArray<AbilityImplementation<never, never>>,
) {
  const ordered = yield* inDependencyOrder(implementations);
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
    return { ...ability, contract: known };
  });

  const abilities = yield* Effect.forEach(ordered, start);
  const names = new Set(ordered.map(({ contract }) => contract.name));
  const keys = new Set(ordered.map(({ contract }) => contract.key));
  const leaveOut = (name: string, reason: unknown) =>
    Effect.logWarning(`The ability ${name} is left out`, reason);

  const refuse = (name: string, reason: string) =>
    leaveOut(name, reason).pipe(Effect.as(false));

  // The first of a name counts, also if it does not start.
  let waiting = yield* Effect.filter(
    optional,
    ({ contract: { name, key } }) => {
      if (names.has(name)) {
        return refuse(name, "Another ability has this name");
      }
      names.add(name);
      // Abilities that use this contract would get the last one that has it.
      if (keys.has(key)) {
        return refuse(name, "Another ability has this contract");
      }
      keys.add(key);
      return Effect.succeed(true);
    },
  );
  while (waiting.length > 0) {
    const ready = waiting.filter(({ contract }) =>
      contract.uses.every(({ key }) => usable.has(key)),
    );
    if (ready.length === 0) {
      yield* Effect.forEach(waiting, ({ contract }) =>
        leaveOut(contract.name, "It uses an ability that is not available"),
      );
      break;
    }
    for (const item of ready) {
      const { contract } = item;
      yield* start(item).pipe(
        Effect.timeout(PATIENCE),
        Effect.map((ability) => {
          abilities.push(ability);
        }),
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => leaveOut(contract.name, cause),
        ),
      );
    }
    waiting = waiting.filter((item) => !ready.includes(item));
  }
  return abilities;
});
