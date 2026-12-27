import { Formatter, Option, Schema } from "effect";
import { hideSecrets } from "suco/hide";

type Json = Schema.Json | undefined;
const SENSITIVE = "(sensitive)";
/** In characters. */
const SHORTEST = 6;
/** Without these, nobody could read the answer. They must be a whole text in quotes. */
const COMMON = /^(?:.{0,2}|true|false|null)$/u;
/** A shorter one must be a word of its own. After a dot, it is a name in an address, as in `module.app`. */
const patternOf = (text: string) =>
  text.length < SHORTEST
    ? new RegExp(
        String.raw`(?<![\p{L}\p{N}_.])${RegExp.escape(text)}(?![\p{L}\p{N}_])`,
        "gu",
      )
    : text;
/** Where a plan and a state have values, and what marks them there. */
const MARKS = [
  ["value", "sensitive"],
  ["values", "sensitive_values"],
  ["before", "before_sensitive"],
  ["after", "after_sensitive"],
] as const;

const fromJson = Schema.decodeOption(Schema.fromJsonString(Schema.Json));
const entriesOf = (value: Json): ReadonlyArray<[string, Json]> =>
  typeof value === "object" && value !== null ? Object.entries(value) : [];
const childOf = (value: Json, key: string) =>
  entriesOf(value).find(([name]) => name === key)?.[1];

/** Make a function that hides the secrets of a plan or a state in a text, and also what looks like one. */
export const makeHide = (json: Schema.Json, raw: string) => {
  // JavaScript changes a number with more than 15 digits. The text of the JSON has it as Terraform shows it.
  const exact = Map.groupBy(raw.match(/-?\d[\d.]{15,}/gu) ?? [], Number);
  const names = new Map<string, boolean>();
  const isSecret = (name: string) => {
    const known = names.get(name) ?? hideSecrets(`${name}="a1"`).endsWith(">");
    names.set(name, known);
    return known;
  };
  const secrets = new Set<string>();
  /** A mark has the same form as its value, and a `true` is for all that is below it. */
  const look = (value: Json, mark: Json, name: string): void => {
    // A name such as `token_ttl` is not about a secret number, so only its mark counts.
    if (typeof value === "number" && mark === true) {
      for (const digits of [`${value}`, ...(exact.get(value) ?? [])]) {
        secrets.add(digits);
      }
    }
    if (typeof value === "string") {
      if (mark === true || isSecret(name)) {
        secrets.add(value);
      }
      if (/^\s*[[{]/u.test(value)) {
        // Such as a policy. Terraform shows what is in it.
        look(Option.getOrUndefined(fromJson(value)), mark, name);
      }
    }
    for (const [key, one] of entriesOf(value)) {
      const isMarked = mark === true || childOf(mark, key);
      look(one, isMarked, Array.isArray(value) ? name : key);
    }
  };
  const walk = (value: Json, name: string): void => {
    for (const [key, mark] of MARKS) {
      look(childOf(value, key), childOf(value, mark), name);
    }
    for (const [key, one] of entriesOf(value)) {
      walk(one, key);
    }
  };
  walk(json, "");
  // A plan has the marks of the variables only in the code.
  const code = childOf(childOf(json, "configuration"), "root_module");
  for (const [key, one] of entriesOf(childOf(json, "variables"))) {
    const variable = childOf(childOf(code, "variables"), key);
    look(one, childOf(variable, "sensitive"), key);
  }

  // A provider can give the same text in another place without a mark, or as a part of another text.
  const forms = [...secrets].filter(Boolean).flatMap((secret) => {
    const quoted = Formatter.formatJson(secret);
    // Without its spaces, a line with only a brace is not hidden everywhere.
    const lines = secret.split("\n").map((line) => line.trim());
    const parts = [quoted.slice(1, -1), secret, ...lines];
    return [quoted, ...parts.filter((part) => !COMMON.test(part))];
  });
  const longestFirst = [...new Set(["(sensitive value)", ...forms])]
    .toSorted((one, other) => other.length - one.length)
    .map(patternOf);
  return (text: string) =>
    hideSecrets(
      longestFirst.reduce<string>(
        (rest, form) => rest.replaceAll(form, SENSITIVE),
        text,
      ),
    );
};
