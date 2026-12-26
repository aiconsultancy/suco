import { Option, type Schema } from "effect";
import type { AbilityContract } from "suco";
import { AREAS } from "../_docs/areas.ts";
import { escape, prose } from "../_docs/html.ts";
import { inWords, shapeOf } from "../_docs/shape.ts";

const table = (title: string, schema: Schema.Top) => {
  const { properties = {}, required = [] } = shapeOf(schema);
  const fields = Object.entries(properties);
  const isDescribed = fields.some(([, { description }]) => description);
  const cells = (tag: string, texts: ReadonlyArray<string>) =>
    `<tr>${texts
      .slice(0, isDescribed ? 3 : 2)
      .map((text) => `<${tag}>${text}</${tag}>`)
      .join("")}</tr>`;
  const rows = fields.map(([name, shape]) => {
    const optional = required.includes(name) ? "" : " (optional)";
    return cells("td", [
      `<code>${escape(name)}</code>`,
      escape(inWords(shape)) + optional,
      prose(shape.description ?? ""),
    ]);
  });
  return rows.length === 0
    ? `<p><b>${title}:</b> nothing</p>`
    : `<table><thead>${cells("th", [title, "Type", "What it is"])}</thead><tbody>${rows.join("")}</tbody></table>`;
};

const line = (title: string, parts: ReadonlyArray<string>) =>
  parts.length === 0 ? "" : `<p><b>${title}:</b> ${parts.join(", ")}</p>`;

const partOf = ({
  name,
  description,
  effect,
  input,
  output,
  errors,
  uses,
  secrets,
}: AbilityContract) =>
  [
    `<h3 id="${name}">${name} <span class="effect ${effect}">${effect}</span></h3>`,
    `<p>${prose(description)}</p>`,
    table("Input", input),
    table("Output", output),
    line(
      "Errors",
      errors.map(({ identifier }) => `<code>${identifier}</code>`),
    ),
    line(
      "Secrets",
      Object.entries(secrets).map(
        ([secret, about]) => `<code>${secret}</code>, ${prose(about)}`,
      ),
    ),
    line(
      "Uses",
      uses.map(
        (used) => `<a href="#${used.name}"><code>${used.name}</code></a>`,
      ),
    ),
  ].join("\n");

/** Each ability of Suco with its contract, by the area that a program imports it from. */
export const reference = () =>
  Object.entries(AREAS)
    .flatMap(([area, { provider }]) => {
      const abilities: ReadonlyArray<{ readonly contract: AbilityContract }> =
        provider.abilities;
      const parts = abilities.flatMap(({ contract }) =>
        // Only Suco calls a secret reader, and nobody finds it in the list.
        Option.isSome(contract.scheme) ? [] : [partOf(contract)],
      );
      return parts.length === 0
        ? []
        : [
            `<h2 id="${area.replace("/", "-")}"><code>${area}</code></h2>`,
            ...parts,
          ];
    })
    .join("\n");
