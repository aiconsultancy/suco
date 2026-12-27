/** Names that the templates import. */
const TEMPLATE_IMPORTS: ReadonlyArray<string> = [
  "Ability",
  "CommandFailed",
  "Effect",
  "FileSystem",
  "FileUnreadable",
  "Layer",
  "Package",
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
  input: {
    subject: Schema.String.annotate({ description: "What to look at" }),
  },
  output: {
    result: Schema.String.annotate({ description: "What it found" }),
  },
}) {}
`;

const implementation = (id: string) =>
  `import { Effect } from "effect";
import { ${id} } from "./contract.ts";

export const ${id}Implementation = ${id}.implement(
  Effect.succeed(({ subject }) => Effect.succeed({ result: subject })),
);
`;

const test = (name: string, id: string) =>
  `import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { RunLog } from "suco/runs";
import { ${id} } from "../src/${name}/contract.ts";
import { ${id}Implementation } from "../src/${name}/run.ts";

test("${name} returns its result", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ability = yield* ${id};
      expect(yield* ability({ subject: "example" })).toEqual({
        result: "example",
      });
    }).pipe(Effect.provide(
        ${id}Implementation.layer.pipe(Layer.provide(RunLog.layerNoop)),
      )),
  ));
`;

/** The generated ability imports this. */
const COMMANDS = "suco/commands";

/** The same as the example in the skill `suco`. */
const projectContract = (name: string, id: string, description: string) =>
  `import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "${COMMANDS}";

export class FileUnreadable extends Schema.TaggedError<FileUnreadable>()(
  "FileUnreadable",
  { path: Schema.String },
) {}

export const Package = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
});

export class ${id} extends Ability("${name}", {
  description: ${description},
  effect: "reads",
  input: {
    folder: Schema.String.annotate({
      description: "It has a folder for each package",
    }),
  },
  output: { untagged: Schema.Array(Package) },
  errors: [FileUnreadable, CommandFailed],
}) {}
`;

const projectImplementation = (id: string) =>
  `import { Effect, FileSystem, Schema } from "effect";
import { makeRun } from "${COMMANDS}";
import { FileUnreadable, ${id}, Package } from "./contract.ts";

const decode = Schema.decodeEffect(Schema.fromJsonString(Package));
const failedAt = (path: string) =>
  Effect.mapError(() => FileUnreadable.make({ path }));

export const ${id}Implementation = ${id}.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const run = yield* makeRun;

    return Effect.fn(function* ({ folder }) {
      const names = yield* fs.readDirectory(folder).pipe(failedAt(folder));
      const packages = yield* Effect.forEach(names, (name) => {
        const path = \`\${folder}/\${name}/package.json\`;
        return fs
          .readFileString(path)
          .pipe(Effect.flatMap(decode), failedAt(path));
      });
      const tags = (yield* run("git", "tag")).split("\\n");
      return {
        untagged: packages.filter(
          ({ name, version }) => !tags.includes(\`\${name}@\${version}\`),
        ),
      };
    });
  }),
);
`;

/** An ability of a project. `description` is a quoted string literal. */
export const projectFiles = (name: string, description: string) => {
  const id = identifierOf(name);
  const folder = `.agents/abilities/${name}`;
  return {
    files: [
      {
        path: `${folder}/contract.ts`,
        contents: projectContract(name, id, description),
      },
      { path: `${folder}/run.ts`, contents: projectImplementation(id) },
    ],
    nextSteps: [
      `Both files in ${folder} work, but only as an example. Read them, and write both again for your task. Set \`effect\` to \`reads\`, \`writes\` or \`destroys\`. An agent sees only the texts in \`description\` and \`annotate\`, and no comment in the code: start the description with the question that the ability answers, and explain each field that its name does not explain. Give it an input only for what changes from call to call, and \`input: {}\` if nothing does. Return only what the caller needs, with counts beside long lists. A bad result, such as a wrong version, is an output, and an error is for work that could not be done.`,
      `Of packages, both can import only \`effect\`, \`effect/encoding\`, \`effect/http\`, \`effect/process\`, \`suco\`, \`suco/commands\`, \`suco/http\`, \`suco/hide\` and \`suco/<provider>\`. To use another ability, such as \`ping-host\`: \`suco show ping-host\` gives the \`import\` to copy, its input and its output. For one of this project, read \`../<name>/contract.ts\`. In the contract, add \`uses: [PingHost]\`, and put its errors in \`errors\`. In run.ts, get it with \`const pingHost = yield* PingHost\` where the example gets \`run\`, and call \`const { reachable } = yield* pingHost({ host })\`. More examples: https://github.com/aiconsultancy/suco/tree/main/examples`,
      `Tell the user what the code does. If you wrote all of it in this session, with all that it imports from the project, run \`suco trust ${name}\` in the project. If not, do that only after a yes of the user. Then try it with \`suco run ${name} --input '{}'\`, with its input. Trust it again after each change. An agent that is connected gets it as a tool from the next start of Suco.`,
    ],
  };
};

/** An ability of Suco itself. `description` is a quoted string literal. */
export const providerFiles = (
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
      { path: `${folder}/src/${name}/run.ts`, contents: implementation(id) },
    ],
    nextSteps: [
      `Replace the placeholder Schemas in ${folder}/src/${name}/contract.ts, then implement run.ts and its test.`,
      `Export the contract and ${id}Implementation from ${folder}/index.ts, and add ${id}Implementation to \`provider\` there. If the provider is new, also give it an entry in \`exports\` of package.json and a line in packages/cli/src/providers.ts.`,
      "Run `make format` and `make check`.",
    ],
  };
};
