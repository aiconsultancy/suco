import { Effect, FileSystem, Layer, Path } from "effect";
import { localValues } from "../../storage/index.ts";
import { StateUnavailable } from "../errors.ts";
import { AbilityStates } from "../service.ts";
import { projectOf } from "./project.ts";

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
