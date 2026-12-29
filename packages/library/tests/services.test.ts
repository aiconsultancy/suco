import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer, Scope } from "effect";
import { Digest } from "effect/crypto";
import {
  addService,
  listServices,
  loadService,
  serviceDigest,
  type Provided,
} from "../src/index.ts";
import { commit, write } from "./fixtures/own-abilities.ts";

const makeProvided = (): Provided => ({
  modules: {
    effect: Effect.promise(() => import("effect")),
    "suco/services": Effect.promise(() => import("suco/services")),
  },
  abilities: [],
  names: new Set(),
});

const pingServiceCode = (label: string, markerPath?: string) => `
import { Effect, Schema } from "effect";
import { EventService } from "suco/services";
${
  markerPath === undefined
    ? ""
    : `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(markerPath)}, "executed");\n`
}
export const PingService = EventService("ping", {
  description: ${JSON.stringify(label)},
  config: { label: Schema.String },
  events: {
    pong: { message: Schema.String },
  },
}).implement((config, runtime) =>
  runtime.emit("pong", { message: config.label }),
);
`;

const serviceWritingImportPath = (marker: string) => `
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, import.meta.dir);
${pingServiceCode("snapshot")}`;

const TestLayer = Layer.mergeAll(BunServices.layer, Digest.layerWebCrypto);

const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    BunServices.BunServices | Digest.Digest | Scope.Scope
  >,
) => effect.pipe(Effect.scoped, Effect.provide(TestLayer), Effect.runPromise);

test("addService copies from local source without executing and refuses overwrite or cron", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const source = join(root, "repo");
      const servicesDir = join(root, "config", "services");
      const marker = join(root, "executed.txt");

      yield* write(source, {
        "services/ping/service.ts": pingServiceCode("local ping", marker),
      });

      const added = yield* addService({ source, name: "ping", servicesDir });
      expect(added.name).toBe("ping");
      expect(added.destination).toBe(join(servicesDir, "ping"));
      expect(added.commit).toBeUndefined();
      expect(existsSync(marker)).toBe(false);

      // Listing works without executing service code.
      const listed = yield* listServices(servicesDir);
      expect(listed.map((item) => item.name)).toEqual(["cron", "ping"]);
      expect(listed[0]?.origin).toBe("built-in");
      expect(listed[1]?.origin).toBe(source);
      expect(existsSync(marker)).toBe(false);

      // Local edits are preserved; second add fails cleanly.
      const installedFile = join(servicesDir, "ping", "service.ts");
      const edited = `${readFileSync(installedFile, "utf8")}\n// local edit\n`;
      writeFileSync(installedFile, edited);
      const second = yield* addService({
        source,
        name: "ping",
        servicesDir,
      }).pipe(Effect.flip);
      expect(second._tag).toBe("ServiceNotAdded");
      expect(second.message).toContain("already exists");
      expect(readFileSync(installedFile, "utf8")).toBe(edited);

      // Built-in cron cannot be replaced.
      const cron = yield* addService({
        source,
        name: "cron",
        servicesDir,
      }).pipe(Effect.flip);
      expect(cron._tag).toBe("ServiceNotAdded");
      expect(cron.message).toContain("reserved");
    }),
  ));

test("addService copies from a Git repository without executing and records commit origin", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const repo = join(root, "git-repo");
      const servicesDir = join(root, "config", "services");
      const marker = join(root, "git-executed.txt");

      const sha = yield* commit(repo, {
        "services/ping/service.ts": pingServiceCode("git ping", marker),
      });

      const added = yield* addService({
        source: `file://${repo}`,
        name: "ping",
        servicesDir,
      });
      // file:// without # uses local path semantics; use git repo via relative/ssh or check origin.
      expect(added.name).toBe("ping");
      expect(existsSync(marker)).toBe(false);

      // Test explicit Git URL checkout with #ref using a non-file git URL isn't possible offline,
      // so verify git checkout directly via repo#HEAD syntax.
      const gitServicesDir = join(root, "config-git", "services");
      const gitAdded = yield* addService({
        source: `${repo}#HEAD`,
        name: "ping",
        servicesDir: gitServicesDir,
      });
      expect(gitAdded.commit).toBe(sha);
      expect(existsSync(marker)).toBe(false);

      const listed = yield* listServices(gitServicesDir);
      expect(listed.map((item) => [item.name, item.origin])).toEqual([
        ["cron", "built-in"],
        ["ping", `${repo}#${sha}`],
      ]);
      expect(existsSync(marker)).toBe(false);
    }),
  ));

test("addService refuses symlinks and paths outside source", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const source = join(root, "repo");
      const servicesDir = join(root, "services");
      const outside = join(root, "outside");
      mkdirSync(outside, { recursive: true });
      writeFileSync(join(outside, "service.ts"), pingServiceCode("escape"));

      yield* write(source, {
        "services/ping/service.ts": pingServiceCode("ok"),
      });
      symlinkSync(
        join(outside, "service.ts"),
        join(source, "services/ping/link.ts"),
      );

      const linkedFile = yield* addService({
        source,
        name: "ping",
        servicesDir,
      }).pipe(Effect.flip);
      expect(linkedFile._tag).toBe("ServiceNotAdded");
      expect(linkedFile.message).toContain("link");

      mkdirSync(join(source, "services"), { recursive: true });
      symlinkSync(outside, join(source, "services/escape"));
      const escape = yield* addService({
        source,
        name: "escape",
        servicesDir,
      }).pipe(Effect.flip);
      expect(escape._tag).toBe("ServiceNotAdded");
      expect(escape.message).toContain("outside");
      expect(existsSync(join(servicesDir, "escape"))).toBe(false);
    }),
  ));

test("loadService and serviceDigest verify digest, bust reload cache, and reject reserved/missing/linked", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const servicesDir = join(root, "services");
      const projectDir = join(root, "project");
      const provided = makeProvided();

      // Never falls back to project directory.
      yield* write(projectDir, {
        "services/ping/service.ts": pingServiceCode("from project"),
      });
      const missing = yield* loadService({
        servicesDir,
        name: "ping",
        provided,
      }).pipe(Effect.flip);
      expect(missing._tag).toBe("ServiceNotLoaded");

      // Reserved name rejected.
      const cron = yield* serviceDigest({ servicesDir, name: "cron" }).pipe(
        Effect.flip,
      );
      expect(cron._tag).toBe("ServiceNotLoaded");
      expect(cron.reason).toContain("reserved");

      // Valid load + digest change causes fresh module evaluation via ?v=<digest>.
      yield* write(servicesDir, {
        "ping/service.ts": pingServiceCode("v1"),
      });
      const first = yield* loadService({ servicesDir, name: "ping", provided });
      expect(first.name).toBe("ping");
      expect(first.service.contract.description).toBe("v1");

      yield* write(servicesDir, {
        "ping/service.ts": pingServiceCode("v2"),
      });
      const second = yield* loadService({
        servicesDir,
        name: "ping",
        provided,
      });
      expect(second.digest).not.toBe(first.digest);
      expect(second.service.contract.description).toBe("v2");

      // Symlink inside installed service rejected.
      const extra = join(root, "extra.ts");
      writeFileSync(extra, "export const x = 1;");
      symlinkSync(extra, join(servicesDir, "ping", "extra.ts"));
      const linked = yield* loadService({
        servicesDir,
        name: "ping",
        provided,
      }).pipe(Effect.flip);
      expect(linked._tag).toBe("ServiceNotLoaded");
      expect(linked.reason).toContain("link");
    }),
  ));

test("loading a changed service refreshes its imported helpers", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const servicesDir = join(root, "services");
      const code = pingServiceCode("placeholder").replace(
        'description: "placeholder"',
        "description: label",
      );
      yield* write(servicesDir, {
        "ping/service.ts": `import { label } from "./helper.ts";\n${code}`,
        "ping/helper.ts": 'export const label = "first";',
      });
      const first = yield* loadService({
        servicesDir,
        name: "ping",
        provided: makeProvided(),
      });
      yield* fs.writeFileString(
        join(servicesDir, "ping/helper.ts"),
        'export const label = "second";',
      );
      const second = yield* loadService({
        servicesDir,
        name: "ping",
        provided: makeProvided(),
      });
      expect(first.service.contract.description).toBe("first");
      expect(second.digest).not.toBe(first.digest);
      expect(second.service.contract.description).toBe("second");
    }),
  ));

test("service imports use an isolated snapshot that closes with its scope", () =>
  run(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const servicesDir = join(root, "services");
      const marker = join(root, "service-path");
      yield* write(servicesDir, {
        "ping/service.ts": serviceWritingImportPath(marker),
      });
      const copied = yield* Effect.gen(function* () {
        yield* loadService({
          servicesDir,
          name: "ping",
          provided: makeProvided(),
        });
        const path = readFileSync(marker, "utf8");
        expect(path).not.toBe(join(servicesDir, "ping"));
        expect(existsSync(path)).toBe(true);
        return path;
      }).pipe(Effect.scoped);
      expect(existsSync(copied)).toBe(false);
    }),
  ));
