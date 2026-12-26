import { expect, test } from "bun:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer } from "effect";
import { FileExists, WriteFile, WriteFileImplementation } from "suco/files";
import { RunLog } from "suco/runs";
import { CreateAbility } from "../src/create-ability/contract.ts";
import { CreateAbilityImplementation } from "../src/create-ability/run.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const freshLayer = () =>
  CreateAbilityImplementation.layer.pipe(
    Layer.provide(WriteFileImplementation.layer),
    Layer.provide(RunLog.layerNoop),
    Layer.provideMerge(BunServices.layer),
  );

test("create-ability scaffolds typechecking code, cleans collisions, and preserves raced user files", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const repository = yield* fs.makeTempDirectoryScoped();
      for (const name of ["node_modules", "packages"]) {
        yield* fs.symlink(`${ROOT}/${name}`, `${repository}/${name}`);
      }
      yield* fs.copyFile(`${ROOT}/package.json`, `${repository}/package.json`);
      yield* fs.writeFileString(
        `${repository}/tsconfig.json`,
        `{"extends":"${ROOT}/tsconfig.json","include":["providers"]}`,
      );

      yield* Effect.gen(function* () {
        const createAbility = yield* CreateAbility;
        const input = {
          repository,
          provider: "hosts",
          name: "read-dns",
          description: 'Say "hi" to `${DNS}`',
        };
        expect((yield* createAbility(input)).files).toHaveLength(3);
        const contract = yield* fs.readFileString(
          `${repository}/providers/hosts/src/read-dns/contract.ts`,
        );
        expect(contract).toContain('class ReadDns extends Ability("read-dns"');
        expect(contract).toContain('"Say \\"hi\\" to `${DNS}`"');
        expect((yield* Effect.flip(createAbility(input)))._tag).toBe(
          "FileExists",
        );

        for (const name of ["schema", "effect", "run-log"]) {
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
        expect({ exitCode, stdout: String(stdout) }).toEqual({
          exitCode: 0,
          stdout: "",
        });

        const blocked = `${repository}/providers/hosts/src/blocked`;
        yield* fs.makeDirectory(blocked, { recursive: true });
        yield* fs.writeFileString(`${blocked}/run.ts`, "mine");
        expect(
          (yield* Effect.flip(
            createAbility({
              repository,
              provider: "hosts",
              name: "blocked",
              description: "Read.",
            }),
          ))._tag,
        ).toBe("FileExists");
        expect(yield* fs.readDirectory(blocked)).toEqual(["run.ts"]);
        expect(yield* fs.readFileString(`${blocked}/run.ts`)).toBe("mine");
        expect(
          yield* fs.exists(
            `${repository}/providers/hosts/tests/blocked.test.ts`,
          ),
        ).toBe(false);
      }).pipe(Effect.provide(freshLayer()));

      // Raced file differing by BOM belongs to another writer and must not be deleted on rollback.
      const racedRepo = yield* fs.makeTempDirectoryScoped();
      const testFile = `${racedRepo}/providers/hosts/tests/read-dns.test.ts`;
      const racedWrite = WriteFile.implement(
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
      yield* CreateAbility.pipe(
        Effect.flatMap((run) =>
          run({
            repository: racedRepo,
            provider: "hosts",
            name: "read-dns",
            description: "Read.",
          }),
        ),
        Effect.flip,
        Effect.provide(
          CreateAbilityImplementation.layer.pipe(
            Layer.provide(racedWrite.layer),
            Layer.provide(Layer.merge(RunLog.layerNoop, BunServices.layer)),
          ),
        ),
      );
      expect(yield* fs.exists(testFile)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(BunServices.layer)),
  ));
