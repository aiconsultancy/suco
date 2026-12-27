import { Schema } from "effect";

const { optionalKey, Record, String, Struct } = Schema;
const Names = optionalKey(Record(String, String));
const Package = Struct({
  // An alias has it, because its folder has another name.
  name: optionalKey(String),
  version: optionalKey(String),
  dependencies: Names,
  devDependencies: Names,
  optionalDependencies: Names,
  peerDependencies: Names,
});
/** By the folder of each package. One without `node_modules` is of the project itself. */
type Packages = Readonly<Record<string, typeof Package.Type>>;
export const PackageLock = Schema.fromJsonString(
  // Very old ones do not have it.
  Struct({ packages: optionalKey(Record(String, Package)) }),
);
const IN = "node_modules/";

/** Node looks in the folder of a package, and then in each one above it. */
const folderOf = (packages: Packages, from: string, name: string) => {
  const parts = from === "" ? [] : from.split("/");
  return [...parts, ""]
    .map((_, up) => [...parts.slice(0, parts.length - up), IN + name].join("/"))
    .find((folder) => packages[folder]);
};

/** Make a function that says which packages in a `package.json` of the project bring one. It can be one of them. */
export const bringersIn = (packages: Packages = {}) => {
  const needs = Object.entries(packages).flatMap(([from, one]) => {
    const { dependencies, devDependencies, optionalDependencies } = one;
    const all = {
      ...dependencies,
      ...devDependencies,
      ...optionalDependencies,
    };
    return Object.keys({ ...all, ...one.peerDependencies }).map((name) => ({
      from,
      name,
      to: folderOf(packages, from, name),
    }));
  });
  const byTarget = Map.groupBy(needs, ({ to }) => to);
  return (name: string, version: string) => {
    const isIt = (folder: string) => {
      const one = packages[folder];
      const itsName = one?.name ?? folder.split(IN).at(-1);
      return itsName === name && one?.version === version;
    };
    const folders = new Set(Object.keys(packages).filter(isIt));
    // The loop also comes to the folders that it adds.
    for (const folder of folders) {
      byTarget.get(folder)?.forEach(({ from }) => folders.add(from));
    }
    const direct = needs.filter(
      ({ from, to = "" }) => !from.includes(IN) && folders.has(to),
    );
    return [...new Set(direct.map((need) => need.name))].toSorted();
  };
};
