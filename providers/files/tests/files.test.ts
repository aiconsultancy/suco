import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Layer, type Schema } from "effect";
import { RunLog } from "suco/runs";
import { ReplaceFile } from "../src/replace-file/contract.ts";
import { ReplaceFileImplementation } from "../src/replace-file/run.ts";
import { ValidateConfig } from "../src/validate-config/contract.ts";
import { ValidateConfigImplementation } from "../src/validate-config/run.ts";
import { WriteFile } from "../src/write-file/contract.ts";
import { WriteFileImplementation } from "../src/write-file/run.ts";

const freshLayer = () =>
  Layer.mergeAll(
    WriteFileImplementation.layer,
    ReplaceFileImplementation.layer,
    ValidateConfigImplementation.layer,
  ).pipe(
    Layer.provide(RunLog.layerNoop),
    Layer.provideMerge(BunServices.layer),
  );

const PORT_SCHEMA = {
  $defs: { Port: { type: "integer" } },
  type: "object",
  properties: { port: { $ref: "#/$defs/Port" } },
  required: ["port"],
  additionalProperties: false,
};

test("write-file creates folders and never replaces a file, and replace-file does", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const writeFile = yield* WriteFile;
      const replaceFile = yield* ReplaceFile;
      const path = `${yield* fs.makeTempDirectoryScoped()}/a/b.txt`;
      yield* writeFile({ path, contents: "one" });
      expect(
        (yield* Effect.flip(writeFile({ path, contents: "two" })))._tag,
      ).toBe("FileExists");
      expect(yield* fs.readFileString(path)).toBe("one");

      yield* replaceFile({ path, contents: "two" });
      expect(yield* fs.readFileString(path)).toBe("two");
      yield* replaceFile({ path: `${path}.d/new.txt`, contents: "new" });
      for (const write of [writeFile, replaceFile]) {
        expect(
          yield* Effect.flip(write({ path: `${path}/c.txt`, contents: "" })),
        ).toMatchObject({ _tag: "FileNotWritten" });
      }
    }).pipe(Effect.scoped, Effect.provide(freshLayer())),
  ));

test.each<
  readonly [
    string,
    string | null,
    Readonly<Record<string, Schema.Json>>,
    string | { readonly config: Schema.Json },
  ]
>([
  [
    "valid YAML with $defs",
    "port: 80\n",
    PORT_SCHEMA,
    { config: { port: 80 } },
  ],
  ["valid JSON", '{"port":80}', PORT_SCHEMA, { config: { port: 80 } }],
  ["wrong type", "port: http\n", PORT_SCHEMA, "ConfigInvalid"],
  ["malformed YAML", "port: [80\n", PORT_SCHEMA, "ConfigInvalid"],
  ["undeclared property", "port: 80\nextra: 1\n", PORT_SCHEMA, "ConfigInvalid"],
  [
    "open object schema",
    "port: 80\nextra: 1\n",
    { type: "object" },
    { config: { port: 80, extra: 1 } },
  ],
  ["missing file", null, PORT_SCHEMA, "ConfigUnreadable"],
])("validate-config: %s", (_, contents, jsonSchema, expected) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const validateConfig = yield* ValidateConfig;
      const path = `${yield* fs.makeTempDirectoryScoped()}/cfg.yaml`;
      if (contents !== null) {
        yield* fs.writeFileString(path, contents);
      }
      const call = validateConfig({ path, jsonSchema });
      if (typeof expected === "string") {
        expect(String((yield* Effect.flip(call))._tag)).toBe(expected);
      } else {
        expect(yield* call).toEqual(expected);
      }
    }).pipe(Effect.scoped, Effect.provide(freshLayer())),
  ),
);
