import { Cause, Context, Effect, Layer, Schema } from "effect";
import {
  type AbilityContract,
  type BoundAbility,
  type AbilityImplementation,
  type AbilityKey,
  AbilityName,
} from "../../ability/index.ts";
import { AbilityRejected } from "../errors.ts";

/** How long an optional ability can take to start. */
const PATIENCE = "5 seconds";

const isAbilityName = Schema.is(AbilityName);

const leaveOut = (name: string, reason: unknown) =>
  Effect.logWarning(`The ability ${name} is left out`, reason);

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
  const keys = new Set<string>();
  // The first of a name counts, also if it does not start.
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
      } else if (names.has(name)) {
        yield* reject(name, "Another ability has this name");
      } else {
        names.add(name);
        // Abilities that use this contract would get the last one that has it.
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
  yield* register(implementations, true);
  yield* register(optional, false);
  return abilities;
});
