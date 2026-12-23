import { Array, Context, Effect, Layer, Schema } from "effect";
import {
  type AbilityContract,
  type AbilityImplementation,
  type AbilityKey,
  AbilityName,
} from "../../ability/index.ts";
import { AbilityRejected } from "../errors.ts";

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

  const placed = new Set<AbilityContract>();
  const ordered: Array<T> = [];
  let waiting = items;
  while (Array.isReadonlyArrayNonEmpty(waiting)) {
    const ready = waiting.filter(({ contract }) =>
      contract.uses.every((used) => placed.has(used)),
    );
    if (ready.length === 0) {
      const [{ contract }] = waiting;
      const missing = contract.uses.filter((used) => !placed.has(used));
      return yield* reject(
        contract,
        `It uses ${missing.map((used) => used.name).join(", ")}, which is not registered or is part of a cycle.`,
      );
    }
    ordered.push(...ready);
    for (const { contract } of ready) {
      placed.add(contract);
    }
    waiting = waiting.filter(({ contract }) => !placed.has(contract));
  }
  return ordered;
});

/** Start each ability after the abilities it uses. */
export const assemble = Effect.fnUntraced(function* <R>(
  implementations: ReadonlyArray<
    AbilityImplementation<never, R | AbilityKey<string>>
  >,
) {
  const ordered = yield* inDependencyOrder(implementations);
  let started = Context.makeUnsafe<AbilityKey<string>>(new Map());

  return yield* Effect.forEach(ordered, ({ layer, bound }) =>
    Effect.gen(function* () {
      const own = yield* Layer.build(layer).pipe(
        Effect.provideContext(started),
      );
      started = Context.merge(started, own);
      return yield* Effect.provideContext(bound, started);
    }),
  );
});
