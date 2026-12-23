/** Names that the templates import. */
const TEMPLATE_IMPORTS: ReadonlyArray<string> = [
  "Ability",
  "Effect",
  "Layer",
  "RunLog",
  "Schema",
];

const identifierOf = (name: string): string => {
  const pascalCase = name
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
  return TEMPLATE_IMPORTS.includes(pascalCase)
    ? `${pascalCase}Ability`
    : pascalCase;
};

const contract = (name: string, id: string, description: string) =>
  `import { Schema } from "effect";
import { Ability } from "../../ability/index.ts";

export class ${id} extends Ability("${name}", {
  description: ${description},
  effect: "reads",
  input: { subject: Schema.String },
  output: { result: Schema.String },
}) {}
`;

const live = (id: string) =>
  `import { Effect } from "effect";
import { ${id} } from "./contract.ts";

export const ${id}Live = ${id}.live(
  Effect.succeed(({ subject }) => Effect.succeed({ result: subject })),
);
`;

const test = (name: string, id: string) =>
  `import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { ${id} } from "../../src/abilities/${name}/contract.ts";
import { ${id}Live } from "../../src/abilities/${name}/live.ts";
import { RunLog } from "../../src/runs/index.ts";

test("${name} returns its result", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ability = yield* ${id};
      expect(yield* ability({ subject: "example" })).toEqual({
        result: "example",
      });
    }).pipe(Effect.provide(
        ${id}Live.layer.pipe(Layer.provide(RunLog.layerNoop)),
      )),
  ));
`;

/** `description` is a quoted string literal. */
export const abilityFiles = (name: string, description: string) => {
  const id = identifierOf(name);
  return {
    // The test comes first: if it exists, no folder is created for the ability.
    files: [
      { path: `tests/abilities/${name}.test.ts`, contents: test(name, id) },
      {
        path: `src/abilities/${name}/contract.ts`,
        contents: contract(name, id, description),
      },
      { path: `src/abilities/${name}/live.ts`, contents: live(id) },
    ],
    nextSteps: [
      `Replace the placeholder Schemas in src/abilities/${name}/contract.ts, then implement live.ts and its test.`,
      `Add ${id}Live to the list in src/app/abilities.ts, and its contract to \`modules\` there.`,
      "Run `make format` and `make check`.",
    ],
  };
};
