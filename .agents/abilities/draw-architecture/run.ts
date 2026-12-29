import { Effect, FileSystem } from "effect";
import { DiagramWriteFailed, DrawArchitecture } from "./contract.ts";
import { diagrams } from "./diagrams.ts";

export const DrawArchitectureImplementation = DrawArchitecture.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = "docs/theme/diagrams";
    return () =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(folder, { recursive: true });
        const files = yield* Effect.forEach(
          Object.entries(diagrams),
          ([name, svg]) => {
            const file = `${folder}/${name}.svg`;
            return fs.writeFileString(file, svg).pipe(Effect.as(file));
          },
        );
        return { files };
      }).pipe(
        Effect.mapError(({ message }) =>
          DiagramWriteFailed.make({ reason: message }),
        ),
      );
  }),
);
