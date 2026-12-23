import { expect, test } from "bun:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer } from "effect";
import { CreateAbility } from "../../src/abilities/create-ability/contract.ts";
import { CreateAbilityLive } from "../../src/abilities/create-ability/live.ts";
import { ValidateConfig } from "../../src/abilities/validate-config/contract.ts";
import { ValidateConfigLive } from "../../src/abilities/validate-config/live.ts";
import {
  FileExists,
  WriteFile,
} from "../../src/abilities/write-file/contract.ts";
import { WriteFileLive } from "../../src/abilities/write-file/live.ts";
import { RunLog } from "../../src/runs/index.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

const freshLayer = () =>
  CreateAbilityLive.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(WriteFileLive.layer, ValidateConfigLive.layer),
    ),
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

test("create-ability scaffolds an ability once and quotes its description", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const createAbility = yield* CreateAbility;
      const input = {
        repository: yield* fs.makeTempDirectoryScoped(),
        name: "read-dns",
        description: 'Say "hi" to `${DNS}`',
      };

      const { files } = yield* createAbility(input);
      expect(files).toHaveLength(3);
      const contract = yield* fs.readFileString(
        `${input.repository}/src/abilities/read-dns/contract.ts`,
      );
      expect(contract).toContain('class ReadDns extends Ability("read-dns"');
      expect(contract).toContain('"Say \\"hi\\" to `${DNS}`"');

      const again = yield* Effect.flip(createAbility(input));
      expect(again._tag).toBe("FileExists");
    }).pipe(Effect.scoped, Effect.provide(freshLayer())),
  ));

test("create-ability removes what it wrote if a file is in the way", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const createAbility = yield* CreateAbility;
      const repository = yield* fs.makeTempDirectoryScoped();
      const folder = `${repository}/src/abilities/read-dns`;
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(`${folder}/live.ts`, "mine");

      const error = yield* Effect.flip(
        createAbility({ repository, name: "read-dns", description: "Read." }),
      );
      expect(error._tag).toBe("FileExists");
      expect(yield* fs.readDirectory(folder)).toEqual(["live.ts"]);
      expect(yield* fs.readFileString(`${folder}/live.ts`)).toBe("mine");
      expect(yield* fs.readDirectory(`${repository}/tests/abilities`)).toEqual(
        [],
      );
    }).pipe(Effect.scoped, Effect.provide(freshLayer())),
  ));

test("scaffolded abilities typecheck, whatever their name", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const createAbility = yield* CreateAbility;
      const repository = yield* fs.makeTempDirectoryScoped();
      for (const shared of [
        "node_modules",
        "src/ability",
        "src/runs",
        "src/state",
        "src/storage",
      ]) {
        yield* fs.makeDirectory(dirname(`${repository}/${shared}`), {
          recursive: true,
        });
        yield* fs.symlink(`${ROOT}/${shared}`, `${repository}/${shared}`);
      }
      yield* fs.copyFile(
        `${ROOT}/tsconfig.json`,
        `${repository}/tsconfig.json`,
      );
      for (const name of ["read-dns", "schema", "effect", "run-log"]) {
        yield* createAbility({ repository, name, description: "Read." });
      }

      const { exitCode, stdout } = Bun.spawnSync(
        [`${ROOT}/node_modules/.bin/tsc`, "--noEmit", "-p", repository],
        { stdout: "pipe" },
      );
      expect(String(stdout)).toBe("");
      expect(exitCode).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(freshLayer())),
  ));

test("create-ability keeps a file that someone else put in place of its own", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const repository = yield* fs.makeTempDirectoryScoped();
      const testFile = `${repository}/tests/abilities/read-dns.test.ts`;
      // Fails on the second file, after another writer replaced the first one
      // with a file that differs only by its byte order mark.
      const WriteFileRaced = WriteFile.live(
        Effect.succeed(({ path, contents }) =>
          path === testFile
            ? fs
                .makeDirectory(dirname(path), { recursive: true })
                .pipe(
                  Effect.andThen(fs.writeFileString(path, `\uFEFF${contents}`)),
                  Effect.as({ path }),
                  Effect.orDie,
                )
            : Effect.fail(FileExists.make({ path })),
        ),
      );
      const layer = CreateAbilityLive.layer.pipe(
        Layer.provide(WriteFileRaced.layer),
        Layer.provide(Layer.merge(RunLog.layerNoop, BunServices.layer)),
      );
      yield* Effect.gen(function* () {
        const createAbility = yield* CreateAbility;
        yield* createAbility({
          repository,
          name: "read-dns",
          description: "Read.",
        }).pipe(Effect.flip);
      }).pipe(Effect.provide(layer));
      expect(yield* fs.exists(testFile)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
  ));
