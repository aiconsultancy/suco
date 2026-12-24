import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem } from "effect";
import { install, restore, stagingArea } from "../src/internal/add.ts";
import { write } from "./fixtures/own-abilities.ts";

test("a failed final rename restores earlier helpers and abilities", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const area = yield* stagingArea(home, "example");
    yield* write(home, {
      "_text/main.ts": "old",
      "hello/live.ts": "before",
      [area.path.slice(home.length + 1) + "/_text/main.ts"]: "new",
    });
    const changes = ["_text", "hello"].map((name) => ({
      name,
      target: home + "/" + name,
      replace: true,
    }));
    // All came back, so this is the reason of the failure, and no copy stays.
    const error = yield* install(changes, area).pipe(Effect.flip);
    expect(error._tag).toBe("PlatformError");
    expect(area.retain).toBe(false);
    expect(yield* fs.readFileString(home + "/_text/main.ts")).toBe("old");
    expect(yield* fs.readFileString(home + "/hello/live.ts")).toBe("before");
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test.each(["all blocked", "one free"])(
  "rollback keeps each occupied destination and its backup: %s",
  (destinations) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const backup = yield* Effect.gen(function* () {
        const area = yield* stagingArea(home, "example");
        yield* write(area.path, {
          "hello.old/a": "original",
          "other.old/a": "other",
        });
        yield* write(home, { "hello/b": "occupied" });
        const names =
          destinations === "all blocked" ? ["hello"] : ["hello", "other"];
        const undo = names.map(
          (name) =>
            [area.path + "/" + name + ".old", home + "/" + name] as const,
        );
        const error = yield* restore(area, undo).pipe(Effect.flip);
        expect(error.message).toContain(area.path);
        return area.path;
      }).pipe(Effect.scoped);
      expect(yield* fs.readFileString(backup + "/hello.old/a")).toBe(
        "original",
      );
      expect(yield* fs.readFileString(home + "/hello/b")).toBe("occupied");
      if (destinations === "one free") {
        expect(yield* fs.readFileString(home + "/other/a")).toBe("other");
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    ),
);
