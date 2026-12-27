import type { Database } from "bun:sqlite";
import { Effect, FileSystem, Layer, Option, Path } from "effect";
import { AbilityStates, optimisticSlot } from "suco/state";
import { localDatabase } from "./files.ts";
import { projectOf } from "./project.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS entries (
    object TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (object, key)
  ) WITHOUT ROWID;
`;

/**
 * Keep state in `directory`, which all processes of the user share. The project
 * is the one that `from` is in. Each read and each write is one statement, so no
 * process has a lock while an ability works.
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
      const use = <A>(folder: string, work: (db: Database) => A) =>
        localDatabase({
          directory: folder,
          name: "state",
          schema: SCHEMA,
        }).pipe(
          Effect.flatMap((database) => database(work)),
          Effect.scoped,
          Effect.provideContext(context),
        );
      return {
        slot: (ability, scope) => {
          const place = Effect.gen(function* () {
            // The ID of a project is an absolute path, so an empty text is not the ID of a project.
            const group =
              scope === "user"
                ? ""
                : (yield* projectOf(paths.resolve(from))).id;
            return { folder: yield* directory, group };
          }).pipe(Effect.provideContext(context));

          return optimisticSlot(
            ability,
            Effect.map(place, ({ folder, group }) => ({
              read: use(folder, (db) => ({
                text: Option.fromUndefinedOr(
                  db
                    .query<{ value: string }, [string, string]>(
                      "SELECT value FROM entries WHERE object = ? AND key = ?",
                    )
                    .get(group, ability)?.value,
                ),
              })),
              swap: ({ text }, after) =>
                use(folder, (db) => {
                  const before = Option.getOrNull(text);
                  const next = Option.getOrNull(after);
                  if (next === null) {
                    return db
                      .query(
                        "DELETE FROM entries WHERE object = ? AND key = ? AND value = ?",
                      )
                      .run(group, ability, before);
                  }
                  return before === null
                    ? db
                        .query(
                          "INSERT INTO entries VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
                        )
                        .run(group, ability, next)
                    : db
                        .query(
                          "UPDATE entries SET value = ? WHERE object = ? AND key = ? AND value = ?",
                        )
                        .run(next, group, ability, before);
                }).pipe(Effect.map(({ changes }) => changes > 0)),
            })),
          );
        },
      };
    }),
  );
