import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  SynchronizedRef,
} from "effect";
import { localValues } from "../storage/index.ts";
import { StateUnavailable } from "./errors.ts";
import { projectOf } from "./internal/project.ts";

/** Who shares the state of an ability: one project, or all projects of a user. */
export type StateScope = "project" | "user";

/** Gets the stored JSON, and returns a result with the JSON to store. */
type Change<A, E> = (
  stored: Option.Option<unknown>,
) => Effect.Effect<readonly [A, Option.Option<unknown>], E>;

/** What one ability remembers, as JSON. */
export interface StateSlot {
  readonly read: Effect.Effect<Option.Option<unknown>, StateUnavailable>;
  /** No other call or process changes the state during `change`. */
  readonly modify: <A, E>(
    change: Change<A, E>,
  ) => Effect.Effect<A, E | StateUnavailable>;
}

interface AbilityStatesContract {
  readonly slot: (ability: string, scope: StateScope) => StateSlot;
}

/** Where abilities keep their state. Without a layer, each use of it fails. */
export const AbilityStates = Context.Reference<AbilityStatesContract>(
  "suco/state/AbilityStates",
  {
    defaultValue: () => ({
      slot: (ability) => {
        const missing = StateUnavailable.make({
          ability,
          reason: "No layer provides AbilityStates",
        });
        return { read: missing, modify: () => missing };
      },
    }),
  },
);

/** Keep state until the process exits. */
export const memoryStatesLayer = Layer.effect(
  AbilityStates,
  Effect.gen(function* () {
    const states = yield* SynchronizedRef.make<ReadonlyMap<string, unknown>>(
      new Map(),
    );
    return {
      slot: (ability) => ({
        read: SynchronizedRef.get(states).pipe(
          Effect.map((all) => Option.fromUndefinedOr(all.get(ability))),
        ),
        modify: (change) =>
          SynchronizedRef.modifyEffect(states, (all) =>
            change(Option.fromUndefinedOr(all.get(ability))).pipe(
              Effect.map(([result, next]) => {
                const others = [...all].filter(([key]) => key !== ability);
                return [
                  result,
                  new Map(
                    Option.isSome(next)
                      ? [...others, [ability, next.value]]
                      : others,
                  ),
                ] as const;
              }),
            ),
          ),
      }),
    };
  }),
);

/**
 * Keep state in `directory`, which all processes of the user share. The project
 * is the one that `from` is in.
 */
export const localStatesLayer = <E extends { readonly message: string }>(
  directory: Effect.Effect<string, E>,
  from = ".",
) =>
  Layer.effect(
    AbilityStates,
    Effect.gen(function* () {
      const paths = yield* Path.Path;
      const context = yield* Effect.context<
        FileSystem.FileSystem | Path.Path
      >();
      return {
        slot: (ability, scope) => {
          const unavailable = (reason: string) =>
            StateUnavailable.make({ ability, reason });
          const values = Effect.gen(function* () {
            return localValues({
              directory: yield* directory,
              name: "state",
              // A project has an absolute path, so this one is of no project.
              group:
                scope === "user"
                  ? ""
                  : (yield* projectOf(paths.resolve(from))).id,
              unavailable,
            });
          }).pipe(Effect.mapError((cause) => unavailable(cause.message)));
          return {
            read: values.pipe(
              Effect.flatMap(({ read }) => read(ability)),
              Effect.provideContext(context),
            ),
            modify: (change) =>
              values.pipe(
                Effect.flatMap(({ modify }) => modify(ability, change)),
                Effect.provideContext(context),
              ),
          };
        },
      };
    }),
  );
