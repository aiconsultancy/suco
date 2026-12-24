import { expect, test } from "bun:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer } from "effect";
import { FileExists, WriteFile, WriteFileLive } from "suco/files";
import { RunLog } from "suco/runs";
import { CreateAbility } from "../src/create-ability/contract.ts";
import { CreateAbilityLive } from "../src/create-ability/live.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

const freshLayer = () =>
  CreateAbilityLive.layer.pipe(
    Layer.provide(WriteFileLive.layer),
    Layer.provide(RunLog.layerNoop),
    Layer.provideMerge(BunServices.layer),
  );

test("create-ability scaffolds an ability once and quotes its description", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const createAbility = yield* CreateAbility;
      const input = {
        repository: yield* fs.makeTempDirectoryScoped(),
        provider: "hosts",
        name: "read-dns",
        description: 'Say "hi" to `${DNS}`',
      };

      const { files } = yield* createAbility(input);
      expect(files).toHaveLength(3);
      const contract = yield* fs.readFileString(
        `${input.repository}/providers/hosts/src/read-dns/contract.ts`,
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
      const folder = `${repository}/providers/hosts/src/read-dns`;
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(`${folder}/live.ts`, "mine");

      const error = yield* Effect.flip(
        createAbility({
          repository,
          provider: "hosts",
          name: "read-dns",
          description: "Read.",
        }),
      );
      expect(error._tag).toBe("FileExists");
      expect(yield* fs.readDirectory(folder)).toEqual(["live.ts"]);
      expect(yield* fs.readFileString(`${folder}/live.ts`)).toBe("mine");
      expect(
        yield* fs.readDirectory(`${repository}/providers/hosts/tests`),
      ).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(freshLayer())),
  ));

test("scaffolded abilities typecheck, whatever their name", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const createAbility = yield* CreateAbility;
      const repository = yield* fs.makeTempDirectoryScoped();
      // A checkout of Suco: its `package.json` gives the name `suco` to its sources.
      for (const name of ["node_modules", "packages"]) {
        yield* fs.symlink(`${ROOT}/${name}`, `${repository}/${name}`);
      }
      yield* fs.copyFile(`${ROOT}/package.json`, `${repository}/package.json`);
      yield* fs.writeFileString(
        `${repository}/tsconfig.json`,
        `{"extends":"${ROOT}/tsconfig.json","include":["providers"]}`,
      );
      for (const name of ["read-dns", "schema", "effect", "run-log"]) {
        yield* createAbility({
          repository,
          provider: "hosts",
          name,
          description: "Read.",
        });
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
      const testFile = `${repository}/providers/hosts/tests/read-dns.test.ts`;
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
          provider: "hosts",
          name: "read-dns",
          description: "Read.",
        }).pipe(Effect.flip);
      }).pipe(Effect.provide(layer));
      expect(yield* fs.exists(testFile)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
  ));
