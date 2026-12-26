import { isBuiltin } from "node:module";
import { Effect, FileSystem, Option, Path, Record, Schema } from "effect";
import { AbilityName } from "suco";
import {
  abilitiesIn,
  readWorkflow,
  WORKFLOW_FILES,
  WorkflowInvalid,
} from "suco/workflows";
import type { AbilitiesNotAdded } from "../errors.ts";
import { isProvided, type Provided } from "./modules.ts";

/** Where a repository can have its abilities. The first that has any counts. */
export const PLACES = ["abilities", ".agents/abilities", "."];

const isAbilityName = Schema.is(AbilityName);

export const isHelper = (name: string) =>
  name.startsWith("_") && isAbilityName(name.slice(1));

/** The file with the code of an ability, and its name before Suco 0.7.0. */
export const [RUN_FILE, OLD_RUN_FILE] = ["run.ts", "live.ts"] as const;
export const isRunFile = (file: string) =>
  file === RUN_FILE || file === OLD_RUN_FILE;

const CODE = /\.[cm]?[jt]s$/u;
/** One of these files is all that a workflow needs. */
export const isWorkflowFile = (file: string) =>
  Object.hasOwn(WORKFLOW_FILES, file);

const transpiler = new Bun.Transpiler({ loader: "ts" });

/** Where an ability is, and the name that the user knows it by. */
export interface AbilityFolder {
  readonly name: string;
  readonly folder: string;
}

/** A folder with abilities, and their names. */
export interface Offer {
  readonly root: string;
  readonly names: ReadonlyArray<string>;
  readonly helpers: ReadonlyArray<string>;
}

/**
 * Whether `folder` is the folder of an ability, and not a namespace that has such
 * folders. If Suco cannot read it, it counts as an ability that does not work.
 */
export const hasCode = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readDirectory(folder).pipe(
    Effect.map((files) =>
      files.some((file) => CODE.test(file) || isWorkflowFile(file)),
    ),
    Effect.orElseSucceed(() => true),
  );
});

/** The file in `folder` with the code of its ability. */
export const runFileIn = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  return yield* Effect.findFirst([RUN_FILE, OLD_RUN_FILE], (file) =>
    fs.exists(paths.join(folder, file)),
  );
});

/** The workflow in `folder`, if it has one, and no code. */
export const workflowIn = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  if (Option.isSome(yield* runFileIn(folder))) {
    return Option.none();
  }
  const [first, ...others] = yield* Effect.filter(
    Record.toEntries(WORKFLOW_FILES),
    ([file]) => fs.exists(paths.join(folder, file)),
  );
  if (first === undefined) {
    return Option.none();
  }
  if (others.length > 0) {
    return yield* WorkflowInvalid.make({
      problems: [`${Object.keys(WORKFLOW_FILES).join(" and ")} are both there`],
    });
  }
  const [file, format] = first;
  const text = yield* fs.readFileString(paths.join(folder, file));
  return yield* readWorkflow(text, format).pipe(Effect.asSome);
});

/** The names in `directory`. A file has none, and neither has a directory that does not exist. */
const entriesOf = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs
    .readDirectory(directory)
    .pipe(
      Effect.catch((error) =>
        (error.reason._tag === "NotFound" || error.reason._tag === "BadResource"
          ? Effect.void
          : Effect.logWarning(
              `Suco cannot read the abilities in ${directory}`,
              error.message,
            )
        ).pipe(Effect.as<Array<string>>([])),
      ),
    );
});

/** The folders in `directory` whose name passes `is`. */
export const directoriesIn = Effect.fnUntraced(function* (
  directory: string,
  is: (name: string) => boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const entries = yield* entriesOf(directory);
  const folders: Array<AbilityFolder> = [];
  for (const name of entries.filter(is).toSorted()) {
    const folder = paths.join(directory, name);
    const info = yield* fs.stat(folder).pipe(Effect.option);
    if (Option.exists(info, ({ type }) => type === "Directory")) {
      folders.push({ name, folder });
    }
  }
  return folders;
});

/** The abilities in `root`, which has one folder for each. */
export const offerOf = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const folders = yield* directoriesIn(
    root,
    (name) => isAbilityName(name) || isHelper(name),
  );
  const names: Array<string> = [];
  const helpers: Array<string> = [];
  for (const { name, folder } of folders) {
    if (isHelper(name)) {
      helpers.push(name);
      continue;
    }
    const complete = yield* fs.readDirectory(folder).pipe(
      Effect.map(
        (files) =>
          files.some(isWorkflowFile) ||
          (files.includes("contract.ts") && files.some(isRunFile)),
      ),
      // A request for an unreadable ability must get the real error.
      Effect.orElseSucceed(() => true),
    );
    if (complete) {
      names.push(name);
    }
  }
  return { root, names, helpers };
});

/** Find the folder of a repository that has abilities. */
export const findOffer = Effect.fnUntraced(function* (
  checkout: string,
  places = PLACES,
) {
  const paths = yield* Path.Path;
  for (const place of places) {
    const offer = yield* offerOf(paths.join(checkout, place));
    if (offer.names.length > 0) {
      return Option.some(offer);
    }
  }
  return Option.none();
});

/** A path in an import. Bun ignores what is after `?`, so `x.ts?/../y.ts` is x.ts, and not y.ts. */
const PATH = /^\.\.?\/[^?#%\\]*$/u;

/**
 * Whether Suco can check the imports of this file. Bun can run any other file as code, also a text
 * file, and for a folder it reads a `package.json`, which can name a file anywhere else.
 */
const canImport = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const isFile = yield* fs.stat(path).pipe(
    Effect.map(({ type }) => type === "File"),
    Effect.orElseSucceed(() => false),
  );
  return isFile && CODE.test(path);
});

/**
 * Read what the ability `name` in `root` imports, without running it. Returns the
 * names of the folders next to it that it needs, or all the imports it cannot use.
 */
export const importsOf = Effect.fnUntraced(function* (
  root: string,
  name: string,
  files: ReadonlyArray<string>,
  provided: Provided,
  failed: (reason: string) => AbilitiesNotAdded,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const needs = new Set<string>();
  const refused = new Set<string>();

  for (const file of files.filter((path) => CODE.test(path))) {
    const path = paths.join(root, name, file);
    if ((yield* fs.stat(path)).type !== "File") {
      continue;
    }
    const text = yield* fs.readFileString(path);
    const imports = yield* Effect.try({
      try: () => transpiler.scanImports(text),
      catch: () => failed(`${name}/${file} is not correct TypeScript`),
    });
    for (const { path: specifier } of imports) {
      const target = paths.resolve(paths.dirname(path), specifier);
      const isPath = PATH.test(specifier);
      const isAllowed = isPath
        ? yield* canImport(target)
        : isBuiltin(specifier) || isProvided(provided, specifier);
      if (!isAllowed) {
        refused.add(specifier);
      } else if (isPath) {
        const [folder = ""] = paths.relative(root, target).split(paths.sep);
        needs.add(folder);
      }
    }
  }
  const workflow = yield* workflowIn(paths.join(root, name)).pipe(
    Effect.catchTag("WorkflowInvalid", ({ problems }) =>
      failed(`${name} is not a correct workflow: ${problems.join("; ")}`),
    ),
  );
  for (const used of Option.match(workflow, {
    onNone: () => [],
    onSome: abilitiesIn,
  })) {
    if (provided.abilities.some(({ contract }) => contract.name === used)) {
      continue;
    }
    if (!(yield* fs.exists(paths.join(root, used)))) {
      return yield* failed(
        `${name} runs ${used}, which is not beside it and not in Suco`,
      );
    }
    needs.add(used);
  }
  needs.delete(name);
  if (refused.size > 0) {
    return yield* failed(
      `${name} imports ${[...refused].join(", ")}, which an ability cannot use`,
    );
  }
  return needs;
});
