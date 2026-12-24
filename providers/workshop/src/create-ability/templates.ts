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
import { Ability } from "suco";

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
import { RunLog } from "suco/runs";
import { ${id} } from "../src/${name}/contract.ts";
import { ${id}Live } from "../src/${name}/live.ts";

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
export const abilityFiles = (
  provider: string,
  name: string,
  description: string,
) => {
  const id = identifierOf(name);
  const folder = `providers/${provider}`;
  return {
    // The test comes first: if it exists, no folder is created for the ability.
    files: [
      { path: `${folder}/tests/${name}.test.ts`, contents: test(name, id) },
      {
        path: `${folder}/src/${name}/contract.ts`,
        contents: contract(name, id, description),
      },
      { path: `${folder}/src/${name}/live.ts`, contents: live(id) },
    ],
    nextSteps: [
      `Replace the placeholder Schemas in ${folder}/src/${name}/contract.ts, then implement live.ts and its test.`,
      `Export the contract and ${id}Live from ${folder}/index.ts, and add ${id}Live to \`provider\` there. If the provider is new, also give it a package.json, an entry in \`exports\` of the root package.json and a line in packages/cli/src/providers.ts, and then run \`bun install\`.`,
      "Run `make format` and `make check`.",
    ],
  };
};
