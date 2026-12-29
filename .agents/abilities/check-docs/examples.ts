import { Result, Schema } from "effect";
import * as suco from "suco";
import type { AbilityContract } from "suco";
import * as commands from "suco/commands";
import { AREAS } from "../_docs/areas.ts";
import { type Code, commandsIn } from "./code.ts";

/** What an example can import. Suco also has names for programs that are not abilities. */
const EXPORTS: Readonly<Record<string, object>> = {
  suco,
  "suco/commands": commands,
  ...AREAS,
};

const CONTRACTS: Readonly<Record<string, AbilityContract>> = Object.fromEntries(
  Object.values(AREAS).flatMap(({ provider }) =>
    provider.abilities.map(({ contract }) => [contract.name, contract]),
  ),
);

/** The commands of Suco, and how many names of abilities can come after each. */
const COMMANDS: Readonly<Record<string, number>> = {
  run: 1,
  show: 1,
  state: 1,
  trust: Infinity,
  list: 0,
  code: 0,
  add: 0,
  share: 0,
  remind: 0,
  daemon: 0,
  service: 0,
  mcp: 0,
};

/** Something that is wrong, and where it is in the text. */
export interface Found {
  readonly index: number;
  readonly problem: string;
}

/** What Suco says about an input, if it refuses it. */
const problemOfInput = (name: string, json: string) => {
  const contract = CONTRACTS[name];
  if (contract === undefined) {
    return [];
  }
  const input = Schema.make<Schema.Codec<unknown, Schema.Json>>(
    Schema.toCodecJson(contract.input).ast,
  );
  // Each ability takes this field beside its own input.
  const own = json.replace(/,?\s*"_suco":\s*\{[^{}]*\}/u, "");
  const decoded = Schema.decodeResult(Schema.fromJsonString(input), {
    onExcessProperty: "error",
  })(own);
  return Result.isFailure(decoded)
    ? [`${name} refuses this: ${decoded.failure.message}`]
    : [];
};

/** Check each command of Suco, and each ability that a program calls. `own` are not in Suco. */
export const checkCommands = (
  { text, language }: Code,
  own: ReadonlySet<string>,
): ReadonlyArray<Found> => {
  const unknown = (name: string) =>
    name in CONTRACTS ||
    own.has(name) ||
    // One that a person added, or a place for a name, as in `suco show <name>`.
    /[/<…]/u.test(name)
      ? []
      : [`There is no ability ${name}`];

  const inShell = ["sh", "inline"].includes(language) ? commandsIn(text) : [];
  return [
    ...inShell.flatMap(({ index, name, args, input }) => {
      const most = COMMANDS[name];
      const problems =
        most === undefined
          ? [`There is no command suco ${name}`]
          : args.slice(0, most).flatMap(unknown);
      const [ability = ""] = args;
      return [
        ...problems,
        ...(input === undefined ? [] : problemOfInput(ability, input)),
      ].map((problem) => ({ index, problem }));
    }),
    ...[...text.matchAll(/\btools\[(["'])(?<name>[^"']+)\1\]/gu)].flatMap(
      ({ index, groups }) =>
        unknown(groups?.["name"] ?? "").map((problem) => ({ index, problem })),
    ),
  ];
};

const IMPORT =
  /^ *import (?<type>type )?\{(?<names>[^}]*)\} from "(?:@aiconsultancy\/)?(?<module>suco[a-z/]*)";/gmu;

/** Check that Suco exports each name that an example imports. `modules` are all of its names. */
export const checkImports = (
  { text }: Code,
  modules: ReadonlySet<string>,
): ReadonlyArray<Found> =>
  [...text.matchAll(IMPORT)].flatMap(({ index, groups = {} }) => {
    const { names = "", module = "", type } = groups;
    if (!modules.has(module)) {
      return [{ index, problem: `There is no ${module}` }];
    }
    const exports = EXPORTS[module];
    // A type is not there when the program runs, and an ability cannot import all modules.
    if (exports === undefined || type !== undefined) {
      return [];
    }
    return names
      .split(",")
      .map((name) => name.trim().replace(/ as .*$/u, ""))
      .filter(
        (name) =>
          name !== "" && !name.startsWith("type ") && !(name in exports),
      )
      .map((name) => ({ index, problem: `${module} does not export ${name}` }));
  });
