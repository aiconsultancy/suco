import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer } from "effect";
import { Digest } from "effect/crypto";
import {
  loadAbilities,
  matchesTrustedRevision,
  snapshotTrustedFolders,
  trustAbilities,
  type Provided,
} from "suco/library";
import {
  implementation,
  HELLO,
  write,
} from "../../library/tests/fixtures/own-abilities.ts";

test("project generations bind the trusted transitive graph and reload fresh code", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const project = {
      project: root,
      source: join(root, "project"),
      directory: join(root, "trusted"),
    };
    const marker = join(root, "imported-from");
    const provided: Provided = {
      modules: {
        effect: Effect.promise(() => import("effect")),
        suco: Effect.promise(() => import("suco")),
      },
      abilities: [],
      names: new Set(),
    };
    const helper = (label: string) => `
      import { writeFileSync } from "node:fs";
      writeFileSync(${JSON.stringify(marker)}, import.meta.dir);
      export const description = ${JSON.stringify(label)};
    `;
    yield* write(project.source, {
      "hello/contract.ts": `
        import { Schema } from "effect";
        import { Ability } from "suco";
        import { description } from "../_first/index.ts";
        export class Hello extends Ability("hello", { description, effect: "reads", input: { subject: Schema.String }, output: { result: Schema.String } }) {}
      `,
      "hello/run.ts": implementation("Hello", HELLO),
      "_first/index.ts": 'export { description } from "../_second/index.ts";',
      "_second/index.ts": helper("first"),
    });
    const trust = trustAbilities(
      project,
      ["hello"],
      provided,
      () => Effect.void,
    );
    yield* trust;
    yield* fs.remove(marker, { force: true });
    const first = yield* snapshotTrustedFolders(project, new Map());
    const firstAbilities = yield* loadAbilities(first.folders, provided);
    expect(firstAbilities[0]?.contract.description).toBe("first");
    expect(readFileSync(marker, "utf8")).not.toContain(project.source);
    expect(readFileSync(marker, "utf8")).not.toContain(project.directory);
    const revision = first.revisions.get("hello");
    expect(yield* matchesTrustedRevision(project, "hello", revision)).toBe(
      true,
    );

    yield* fs.writeFileString(
      join(project.source, "_second/index.ts"),
      helper("second"),
    );
    yield* trust;
    expect(yield* matchesTrustedRevision(project, "hello", revision)).toBe(
      false,
    );
    const second = yield* snapshotTrustedFolders(project, new Map());
    const secondAbilities = yield* loadAbilities(second.folders, provided);
    expect(secondAbilities[0]?.contract.description).toBe("second");
    expect(
      yield* matchesTrustedRevision(
        project,
        "hello",
        second.revisions.get("hello"),
      ),
    ).toBe(true);

    yield* fs.remove(marker, { force: true });
    yield* fs.writeFileString(
      join(project.source, "_second/index.ts"),
      helper("untrusted"),
    );
    expect(
      yield* matchesTrustedRevision(
        project,
        "hello",
        second.revisions.get("hello"),
      ),
    ).toBe(false);
    expect(existsSync(marker)).toBe(false);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(BunServices.layer, Digest.layerWebCrypto)),
    Effect.runPromise,
  ));
