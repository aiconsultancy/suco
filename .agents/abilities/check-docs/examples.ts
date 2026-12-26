import { Result, Schema } from "effect";
import * as suco from "suco";
import type { AbilityContract } from "suco";
import * as commands from "suco/commands";
import * as files from "suco/files";
import * as history from "suco/history";
import * as hosts from "suco/hosts";
import * as linear from "suco/linear";
import * as proxmox from "suco/proxmox";
import * as secrets from "suco/secrets";
import * as workshop from "suco/workshop";

const AREAS = {
  "suco/files": files,
  "suco/history": history,
  "suco/hosts": hosts,
  "suco/linear": linear,
  "suco/proxmox": proxmox,
  "suco/secrets": secrets,
  "suco/workshop": workshop,
};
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

/** The commands of Suco, and whether what follows is the name of an ability. */
const COMMANDS: Readonly<Record<string, boolean>> = {
  run: true,
  show: true,
  state: true,
  trust: true,
  list: false,
  code: false,
  add: false,
  share: false,
  remind: false,
  mcp: false,
};

/** Something that is wrong, and where it is in the text. */
export interface Found {
  readonly index: number;
  readonly problem: string;
}

const none: ReadonlyArray<Found> = [];

/** What Suco says about an input, if it refuses it. */
const checkInput = (name: string, json: string, index: number) => {
  const contract = CONTRACTS[name];
  if (contract === undefined) {
    return none;
  }
  const input = Schema.make<Schema.Codec<unknown, Schema.Json>>(
    Schema.toCodecJson(contract.input).ast,
  );
  const decoded = Schema.decodeResult(Schema.fromJsonString(input), {
    onExcessProperty: "error",
  })(json);
  return Result.isFailure(decoded)
    ? [{ index, problem: `${name} refuses this: ${decoded.failure.message}` }]
    : none;
};

/** A command of Suco in a shell. It has an input in quotes, or in the lines that follow. */
const COMMAND =
  /(?<=^|[\s`(])suco +(?<command>[a-z]+)(?: +(?<name>[a-z][a-z0-9/-]*))?(?:(?: \\\n)? *--input(?: \\\n)? *(?:'(?<quoted>[^']*)'|- <<'JSON'\n(?<lines>.*?)\nJSON$))?/gmsu;

/** Check each command of Suco, and each ability that a program calls. `own` are not in Suco. */
export const checkCommands = (
  text: string,
  own: ReadonlySet<string>,
): ReadonlyArray<Found> => {
  const unknown = (name: string, index: number) =>
    name in CONTRACTS || own.has(name) || name.includes("/")
      ? none
      : [{ index, problem: `There is no ability ${name}` }];

  const inShell = [...text.matchAll(COMMAND)].flatMap(
    ({ index, groups = {} }) => {
      const { command = "", name, quoted, lines } = groups;
      const takesName = COMMANDS[command];
      if (takesName === undefined) {
        return [{ index, problem: `There is no command suco ${command}` }];
      }
      const input = quoted ?? lines;
      return !takesName || name === undefined
        ? none
        : [
            ...unknown(name, index),
            ...(input === undefined ? none : checkInput(name, input, index)),
          ];
    },
  );
  const inPrograms = [...text.matchAll(/tools\["([^"]+)"\]/gu)].flatMap(
    ({ index, 1: name = "" }) => unknown(name, index),
  );
  return [...inShell, ...inPrograms];
};

/** Check that Suco exports each name that an example imports from it. */
export const checkImports = (text: string): ReadonlyArray<Found> =>
  [
    ...text.matchAll(
      /^ *import (?<type>type )?\{(?<names>[^}]*)\} from "(?:@aiconsultancy\/)?(?<module>suco[a-z/]*)";/gmu,
    ),
  ].flatMap(({ index, groups = {} }) => {
    const { names = "", module = "", type } = groups;
    // A program in the cloud imports this one, and an ability cannot.
    if (module === "suco/alchemy" || type !== undefined) {
      return none;
    }
    const exports = EXPORTS[module];
    if (exports === undefined) {
      return [{ index, problem: `There is no ${module}` }];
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
