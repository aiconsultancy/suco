import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer } from "effect";
import { RunLog } from "suco/runs";
import { ValidateConfig } from "../src/validate-config/contract.ts";
import { ValidateConfigLive } from "../src/validate-config/live.ts";
import { WriteFile } from "../src/write-file/contract.ts";
import { WriteFileLive } from "../src/write-file/live.ts";

const freshLayer = () =>
  Layer.mergeAll(WriteFileLive.layer, ValidateConfigLive.layer).pipe(
    Layer.provide(RunLog.layerNoop),
    Layer.provideMerge(BunServices.layer),
  );

test("write-file creates folders and replaces a file only on request", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const writeFile = yield* WriteFile;
      const path = `${yield* fs.makeTempDirectoryScoped()}/a/b.txt`;

      yield* writeFile({ path, contents: "one", overwrite: false });
      const refused = yield* writeFile({
        path,
        contents: "two",
        overwrite: false,
      }).pipe(Effect.flip);
      expect(refused._tag).toBe("FileExists");
      expect(yield* fs.readFileString(path)).toBe("one");

      yield* writeFile({ path, contents: "two", overwrite: true });
      expect(yield* fs.readFileString(path)).toBe("two");

      const underFile = yield* writeFile({
        path: `${path}/c.txt`,
        contents: "three",
        overwrite: true,
      }).pipe(Effect.flip);
      expect(underFile._tag).toBe("FileNotWritten");
    }).pipe(Effect.scoped, Effect.provide(freshLayer())),
  ));

test("validate-config reads YAML and JSON and names what is wrong", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const validateConfig = yield* ValidateConfig;
      const dir = yield* fs.makeTempDirectoryScoped();
      const jsonSchema = {
        type: "object",
        properties: { port: { type: "integer" } },
        required: ["port"],
      };
      const check = (name: string, contents: string) =>
        fs
          .writeFileString(`${dir}/${name}`, contents)
          .pipe(
            Effect.orDie,
            Effect.andThen(
              validateConfig({ path: `${dir}/${name}`, jsonSchema }),
            ),
          );

      expect(yield* check("a.yaml", "port: 80\n")).toEqual({
        config: { port: 80 },
      });
      expect(yield* check("a.json", '{"port":80}')).toEqual({
        config: { port: 80 },
      });
      const wrongType = yield* Effect.flip(check("b.yaml", "port: http\n"));
      expect(wrongType._tag).toBe("ConfigInvalid");
      const notYaml = yield* Effect.flip(check("c.yaml", "port: [80\n"));
      expect(notYaml._tag).toBe("ConfigInvalid");
      const missing = yield* Effect.flip(
        validateConfig({ path: `${dir}/none.yaml`, jsonSchema }),
      );
      expect(missing._tag).toBe("ConfigUnreadable");
    }).pipe(Effect.scoped, Effect.provide(freshLayer())),
  ));

test("validate-config follows $defs and refuses undeclared properties", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const validateConfig = yield* ValidateConfig;
      const path = `${yield* fs.makeTempDirectoryScoped()}/a.yaml`;
      const jsonSchema = {
        $defs: { Port: { type: "integer" } },
        type: "object",
        properties: { port: { $ref: "#/$defs/Port" } },
        additionalProperties: false,
      };

      yield* fs.writeFileString(path, "port: 80\n");
      expect(yield* validateConfig({ path, jsonSchema })).toEqual({
        config: { port: 80 },
      });
      yield* fs.writeFileString(path, "port: 80\nextra: 1\n");
      const extra = yield* Effect.flip(validateConfig({ path, jsonSchema }));
      expect(extra._tag).toBe("ConfigInvalid");
      expect(
        yield* validateConfig({ path, jsonSchema: { type: "object" } }),
      ).toEqual({ config: { port: 80, extra: 1 } });
    }).pipe(Effect.scoped, Effect.provide(freshLayer())),
  ));
