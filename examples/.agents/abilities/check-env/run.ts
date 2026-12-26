import { Effect, FileSystem } from "effect";
import { CheckEnv, EnvUnreadable } from "./contract.ts";

const namesIn = (text: string) =>
  [...text.matchAll(/^\s*(?:export\s+)?(\w+)\s*=/gmu)].map(
    ([, name = ""]) => name,
  );

export const CheckEnvImplementation = CheckEnv.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const read = (path: string) =>
      fs.readFileString(path).pipe(
        Effect.map(namesIn),
        Effect.catchTag("PlatformError", () => EnvUnreadable.make({ path })),
      );

    return Effect.fn(function* () {
      const needed = yield* read(".env.example");
      const names = yield* read(".env");
      return { missing: needed.filter((name) => !names.includes(name)) };
    });
  }),
);
