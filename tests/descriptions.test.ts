import { expect, test } from "bun:test";
import { join } from "node:path";
import { Glob } from "bun";
import { Schema } from "effect";
import type { AbilityContract } from "suco";
import { hideSecrets } from "suco/hide";
import { contractOf } from "../packages/cli/src/describe.ts";

const ROOT = join(import.meta.dir, "..");
const FILES = [
  ...new Glob("abilities/*/[a-z]*/contract.ts").scanSync({ cwd: ROOT }),
  ...new Glob("providers/*/src/*/contract.ts").scanSync({ cwd: ROOT }),
].toSorted();

const isAbility = (
  value: unknown,
): value is { readonly contract: AbilityContract } =>
  typeof value === "function" && "contract" in value;
const Described = Schema.is(Schema.Struct({ description: Schema.String }));

/** Each description in a value, also in what a Schema makes of a text. */
const descriptionsIn = (
  value: unknown,
  seen = new Set<unknown>(),
): Set<string> => {
  if (typeof value !== "object" || value === null || seen.has(value)) {
    return new Set();
  }
  seen.add(value);
  const inside = Object.values(value).flatMap((one) => [
    ...descriptionsIn(one, seen),
  ]);
  return new Set(Described(value) ? [value.description, ...inside] : inside);
};

test("there are contracts of both kinds", () => {
  expect(FILES.at(0)).toStartWith("abilities/");
  expect(FILES.at(-1)).toStartWith("providers/");
});

test.each(FILES)("an agent sees each description in %s", async (file) => {
  const all: Readonly<Record<string, unknown>> = await import(join(ROOT, file));
  const abilities = Object.values(all).filter((one) => isAbility(one));
  expect(abilities).toHaveLength(1);
  for (const { contract } of abilities) {
    const { input, output } = contractOf(contract);
    const shown = descriptionsIn([input, output]);
    const written = descriptionsIn([contract.input.ast, contract.output.ast]);
    expect([...written].filter((text) => !shown.has(text))).toEqual([]);
    // The error says this if one is not set, and an error hides what looks like a secret.
    for (const [name, text] of Object.entries(contract.secrets)) {
      const reason = `${name} is not set. It is ${text}`;
      expect(hideSecrets(reason)).toBe(reason);
    }
  }
});
