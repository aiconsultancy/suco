/**
 * The rules for what is in which folder and what can import what. They take plain
 * data, so that a test can also show that they find a mistake.
 */

export interface SlicePolicy {
  readonly dir: string;
  /** The slices that it can import. */
  readonly imports: readonly string[];
  /** It puts all others together, and its files have no fixed names. */
  readonly isApp?: boolean;
}

export interface Policy {
  readonly maxNonBlankLines: number;
  /** The only files that run an Effect. */
  readonly hostBridges: readonly string[];
  /** Files that import what a user has in a folder, so not a literal path. */
  readonly loaders: readonly string[];
  /** Packages that also work without Bun, such as in a Cloudflare Worker. */
  readonly portable: readonly string[];
  readonly slices: Readonly<Record<string, SlicePolicy>>;
  /** Each folder in `providers/`. It can also import other providers. */
  readonly provider: Pick<SlicePolicy, "imports">;
}

export interface Import {
  readonly specifier: string;
  /** The file in this repository that it leads to. */
  readonly target?: string;
}

/** Each source file, with what it imports. */
export type Graph = ReadonlyMap<string, readonly Import[]>;

/** What the `package.json` of a package declares, by the folder of the package. */
export type Dependencies = Readonly<Record<string, readonly string[]>>;

interface Slice extends SlicePolicy {
  readonly name: string;
  readonly isProvider: boolean;
}

const PROVIDER = /^providers\/([^/]+)\//u;
const PACKAGE = /^(?:packages|providers)\/[^/]+(?=\/)/u;
const KEBAB = /^[a-z][a-z0-9-]*$/u;
/** What a slice can have next to `internal/`. */
const SLICE_FILES = ["index.ts", "service.ts", "errors.ts", "schemas.ts"];
/** What another slice of the same package can import. */
const ENTRIES = ["index.ts", "service.ts"];

export const packageOf = (file: string): string =>
  PACKAGE.exec(file)?.[0] ?? "";

/** The slice that a file is in. A provider needs no entry in the policy. */
export const sliceOf = (file: string, policy: Policy): Slice | undefined => {
  const provider = PROVIDER.exec(file)?.[1];
  if (provider !== undefined) {
    return {
      ...policy.provider,
      name: provider,
      dir: `providers/${provider}`,
      isProvider: true,
    };
  }
  const found = Object.entries(policy.slices).find(([, { dir }]) =>
    file.startsWith(`${dir}/`),
  );
  return found && { ...found[1], name: found[0], isProvider: false };
};

/** The name of an npm package in an import, without the path in it. */
const packageNameOf = (specifier: string) =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

const isSliceFile = (path: string) =>
  SLICE_FILES.includes(path) || path.startsWith("internal/");

/** A file that is in no place that has a meaning. */
const isMisplaced = (file: string, slice: Slice) => {
  const path = file.slice(slice.dir.length + 1);
  if (slice.isApp === true) {
    return false;
  }
  if (!slice.isProvider) {
    return !isSliceFile(path);
  }
  return !(
    path === "index.ts" ||
    /^src\/[^/]+\/./u.test(path) ||
    (path.startsWith("client/") && isSliceFile(path.slice("client/".length)))
  );
};

/** What is wrong with the places and the names of `files`. */
export const checkFiles = (
  files: readonly string[],
  policy: Policy,
): string[] => {
  const all = new Set(files);
  const problems: string[] = [];
  const required = new Set([...policy.hostBridges, ...policy.loaders]);
  for (const { dir, isApp } of Object.values(policy.slices)) {
    if (isApp !== true) {
      required.add(`${dir}/index.ts`);
    }
  }

  for (const file of files) {
    const slice = sliceOf(file, policy);
    if (slice === undefined) {
      problems.push(`unowned: ${file}`);
      continue;
    }
    if (!file.endsWith(".ts")) {
      problems.push(`not TypeScript: ${file}`);
    }
    const folders = file.split("/").slice(0, -1);
    if (!folders.every((folder) => KEBAB.test(folder))) {
      problems.push(`not kebab-case: ${file}`);
    }
    if (isMisplaced(file, slice)) {
      problems.push(`misplaced: ${file}`);
    }
    if (slice.isProvider) {
      required.add(`${slice.dir}/index.ts`);
      const ability = /^providers\/[^/]+\/src\/[^/]+/u.exec(file)?.[0];
      if (ability !== undefined) {
        required.add(`${ability}/contract.ts`).add(`${ability}/live.ts`);
      }
      if (file.startsWith(`${slice.dir}/client/`)) {
        required.add(`${slice.dir}/client/index.ts`);
      }
    }
  }
  for (const file of required) {
    if (!all.has(file)) {
      problems.push(`missing: ${file}`);
    }
  }
  // Without this, nothing checks a package after somebody gives it another name.
  for (const folder of policy.portable) {
    if (!files.some((file) => packageOf(file) === folder)) {
      problems.push(`missing: ${folder}`);
    }
  }
  return problems;
};

/** Whether `file` can import `target`, which is in the same provider. */
const isAllowedInProvider = (file: string, target: string, dir: string) => {
  const [part = "", unit = ""] = file.slice(dir.length + 1).split("/");
  const [toPart = "", toUnit = "", ...rest] = target
    .slice(dir.length + 1)
    .split("/");
  if (toPart === "client") {
    return part === "client" || toUnit === "index.ts";
  }
  if (part === "index.ts") {
    return (
      toPart === "src" && ["contract.ts", "live.ts"].includes(rest.join("/"))
    );
  }
  // An ability uses another one only by its contract.
  return (
    part === "src" &&
    toPart === "src" &&
    (unit === toUnit || rest.join("/") === "contract.ts")
  );
};

/** What is wrong with an import that stays in this repository. */
const checkLocalImport = (
  file: string,
  { specifier, target }: Import & { readonly target: string },
  policy: Policy,
): string | undefined => {
  const from = sliceOf(file, policy);
  // The version of Suco is only there.
  if (from?.isApp === true && specifier === "suco/package.json") {
    return undefined;
  }
  const to = sliceOf(target, policy);
  if (from === undefined || to === undefined) {
    return "unowned";
  }
  const isSamePackage = packageOf(file) === packageOf(target);
  if (specifier.startsWith(".") !== isSamePackage) {
    return isSamePackage ? "own public name" : "path to another package";
  }
  if (from.name === to.name) {
    return from.isProvider && !isAllowedInProvider(file, target, from.dir)
      ? "private"
      : undefined;
  }
  if (isSamePackage && !ENTRIES.includes(target.slice(to.dir.length + 1))) {
    return "private";
  }
  return from.imports.includes(to.name) ||
    (to.isProvider && (from.isProvider || from.isApp === true))
    ? undefined
    : `${from.name} cannot use ${to.name}`;
};

/** The files of each group that import each other in a circle. */
const cyclesIn = (graph: Graph): string[] => {
  const done = new Set<string>();
  const cycles: string[] = [];
  const visit = (file: string, path: readonly string[]) => {
    if (path.includes(file)) {
      cycles.push([...path.slice(path.indexOf(file)), file].join(" -> "));
      return;
    }
    if (done.has(file)) {
      return;
    }
    for (const { target } of graph.get(file) ?? []) {
      if (target !== undefined) {
        visit(target, [...path, file]);
      }
    }
    done.add(file);
  };
  for (const file of graph.keys()) {
    visit(file, []);
  }
  return cycles;
};

/** What is wrong with the imports of the source files. */
export const checkImports = (
  graph: Graph,
  dependencies: Dependencies,
  policy: Policy,
): string[] => {
  const problems = cyclesIn(graph).map((cycle) => `cycle: ${cycle}`);
  const used = new Set<string>();

  for (const [file, imports] of graph) {
    const home = packageOf(file);
    for (const { specifier, target } of imports) {
      const say = (problem: string) =>
        problems.push(`${problem}: ${file} -> ${specifier}`);
      if (/^(?:\/|file:)/u.test(specifier)) {
        say("absolute path");
        continue;
      }
      if (target !== undefined) {
        const problem = checkLocalImport(file, { specifier, target }, policy);
        if (problem !== undefined) {
          say(problem);
        }
      }
      if (/^(?:bun|node)(?::|$)/u.test(specifier)) {
        if (policy.portable.includes(home)) {
          say("not portable");
        }
        continue;
      }
      const name = packageNameOf(specifier);
      const isPath = specifier.startsWith(".");
      if (target === undefined && (isPath || name === "suco")) {
        say("not in this repository");
      }
      if (isPath) {
        continue;
      }
      used.add(`${home} ${name}`);
      if (dependencies[home]?.includes(name) !== true) {
        say("not in the package.json of its package");
      }
      // Bun installs only what the root has if Suco comes from Git.
      if (name !== "suco" && dependencies[""]?.includes(name) !== true) {
        say("not in the root package.json");
      }
    }
  }
  for (const [home, names] of Object.entries(dependencies)) {
    for (const name of names) {
      if (home !== "" && !used.has(`${home} ${name}`)) {
        problems.push(`unused dependency: ${home} ${name}`);
      }
    }
  }
  return problems;
};
