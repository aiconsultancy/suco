import { Effect, FileSystem, Path, Schema } from "effect";
import { CommandFailed, makeExecute } from "suco/commands";
import { escape, prose } from "../_docs/html.ts";
import { inWords, Shape } from "../_docs/shape.ts";

const SUCO = "packages/cli/src/main.ts";
/** It has a folder for each name that `suco add` takes. */
const TO_ADD = "abilities";
const ALL = `return search("").map(({ name }) =>
  search(name).find((one) => one.name === name));`;

const Failure = Schema.Struct({
  $ref: Schema.String,
  $defs: Schema.Record(
    Schema.String,
    Schema.Struct({
      properties: Schema.optionalKey(
        Schema.Struct({
          _tag: Schema.optionalKey(
            Schema.Struct({ enum: Schema.Array(Schema.String) }),
          ),
        }),
      ),
    }),
  ),
});
const Contract = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  effect: Schema.String,
  /** Only a built-in ability has it. */
  import: Schema.optionalKey(Schema.String),
  input: Shape,
  output: Shape,
  errors: Schema.Array(Failure),
  uses: Schema.Array(Schema.Struct({ ability: Schema.String })),
  secrets: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  state: Schema.optionalKey(Schema.Struct({ scope: Schema.String })),
  keepResults: Schema.optionalKey(Schema.Int),
});
const Added = Schema.fromJsonString(
  Schema.Struct({ abilities: Schema.Array(Schema.String) }),
);
const Listed = Schema.fromJsonString(
  Schema.Struct({ value: Schema.Array(Contract) }),
);

export interface Entry {
  readonly contract: typeof Contract.Type;
  /** The name that adds it. A built-in ability has none. */
  readonly addedBy: string | undefined;
}

/**
 * Make a function that asks Suco itself for all abilities: add those that are not built in for a user who has nothing yet,
 * and list them all.
 */
export const makeReadCatalogue = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const execute = yield* makeExecute;

  return Effect.fnUntraced(function* () {
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "suco-docs-" });
    const main = paths.resolve(SUCO);
    const suco = Effect.fnUntraced(function* (...args: ReadonlyArray<string>) {
      const { exitCode, stdout, stderr } = yield* execute(
        "bun",
        [main, ...args],
        {
          folder: home,
          env: {
            HOME: home,
            USERPROFILE: home,
            APPDATA: undefined,
            LOCALAPPDATA: undefined,
            XDG_CONFIG_HOME: undefined,
            XDG_STATE_HOME: undefined,
            SUCO_DATA: "memory",
          },
        },
      );
      return exitCode === 0
        ? stdout
        : yield* CommandFailed.make({
            command: `suco ${args.join(" ")}`,
            reason: stderr.trim(),
          });
    });

    const names = (yield* fs.readDirectory(TO_ADD)).toSorted();
    const added = yield* Effect.forEach(names, (name) =>
      suco("add", name).pipe(
        Effect.flatMap(Schema.decodeEffect(Added)),
        Effect.map(({ abilities }) =>
          abilities.map((one) => [one, name] as const),
        ),
      ),
    );
    const addedBy: Readonly<Record<string, string>> = Object.fromEntries(
      added.flat(),
    );
    const { value } = yield* suco("code", ALL).pipe(
      Effect.flatMap(Schema.decodeEffect(Listed)),
    );
    // Suco leaves out an ability that does not load, with only a warning.
    const missing = Object.keys(addedBy).filter(
      (name) => !value.some((contract) => contract.name === name),
    );
    if (missing.length > 0) {
      return yield* CommandFailed.make({
        command: "suco code",
        reason: `These abilities do not load: ${missing.join(", ")}`,
      });
    }
    return value
      .map((contract): Entry => ({ contract, addedBy: addedBy[contract.name] }))
      .toSorted((a, b) => (a.contract.name < b.contract.name ? -1 : 1));
  }, Effect.scoped);
});

const table = (title: string, { properties = {}, required = [] }: Shape) => {
  const fields = Object.entries(properties);
  const isDescribed = fields.some(([, { description }]) => description);
  const cells = (tag: string, texts: ReadonlyArray<string>) =>
    `<tr>${texts
      .slice(0, isDescribed ? 3 : 2)
      .map((text) => `<${tag}>${text}</${tag}>`)
      .join("")}</tr>`;
  const rows = fields.map(([name, shape]) =>
    cells("td", [
      `<code>${escape(name)}</code>`,
      escape(inWords(shape)) + (required.includes(name) ? "" : " (optional)"),
      prose(shape.description ?? ""),
    ]),
  );
  return rows.length === 0
    ? `<p><b>${title}:</b> nothing</p>`
    : `<table><thead>${cells("th", [title, "Type", "What it is"])}</thead><tbody>${rows.join("")}</tbody></table>`;
};

const line = (title: string, parts: ReadonlyArray<string>) =>
  parts.length === 0 ? "" : `<p><b>${title}:</b> ${parts.join(", ")}</p>`;

const tagOf = ({ $ref, $defs }: typeof Failure.Type) => {
  const name = $ref.replace(/^.*\//u, "");
  return $defs[name]?.properties?._tag?.enum[0] ?? name;
};

const entryOf = ({ contract, addedBy }: Entry) => {
  const { name, description, effect, input, output, errors, uses } = contract;
  const code = (text: string) => `<code>${escape(text)}</code>`;
  const id = escape(name);
  const does = escape(effect);
  return `<details class="ability" data-effect="${does}">
<summary><h3 id="${id}" data-ability>${id} <span class="effect ${does}">${does}</span></h3>
<span class="about">${prose(description)}</span></summary>
${addedBy === undefined ? "" : `<p><b>Get it:</b> ${code(`suco add ${addedBy}`)}</p>`}
${table("Input", input)}
${table("Output", output)}
${line("Errors", errors.map(tagOf).map(code))}
${line(
  "Secrets",
  Object.entries(contract.secrets ?? {}).map(
    ([secret, about]) => `${code(secret)}, ${prose(about)}`,
  ),
)}
${line("Remembers", [
  ...(contract.state === undefined
    ? []
    : [`something for each ${escape(contract.state.scope)}`]),
  ...(contract.keepResults === undefined
    ? []
    : [`its last ${String(contract.keepResults)} results`]),
])}
${line(
  "Uses",
  uses.map(
    ({ ability }) => `<a href="#${escape(ability)}">${code(ability)}</a>`,
  ),
)}
${contract.import === undefined ? "" : `<p><b>In your own ability:</b></p><div class="code"><pre><code>${escape(contract.import)}</code></pre></div>`}
</details>`;
};

/** With JavaScript, `page.js` shows this and makes it work. */
const FILTER = `<div class="filter" hidden>
<label for="filter">Filter the abilities</label>
<input id="filter" type="search" placeholder="Such as snapshot" autocomplete="off" />
<fieldset><legend>Effect</legend>${["reads", "writes", "destroys"]
  .map(
    (effect) =>
      `<label class="${effect}"><input type="checkbox" value="${effect}" checked /> ${effect}</label>`,
  )
  .join("")}</fieldset>
<p role="status"></p>
</div>`;

/** The list for the page of the catalogue, with a part for each name that adds some. */
export const catalogueOf = (entries: ReadonlyArray<Entry>) => {
  const names = entries.flatMap(({ addedBy }) => addedBy ?? []);
  return [
    FILTER,
    ...[undefined, ...new Set(names.toSorted())].map((name) => {
      const own = entries.filter(({ addedBy }) => addedBy === name);
      const title =
        name === undefined
          ? '<h2 id="built-in">Built in</h2>'
          : `<h2 id="add-${escape(name)}">Add <code>${escape(name)}</code></h2>`;
      return `<section>${title}\n${own.map(entryOf).join("\n")}</section>`;
    }),
  ].join("\n");
};
