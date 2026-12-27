/** A file of tests, and the sets of first-party abilities that it adds or imports. */
export interface Tests {
  readonly file: string;
  readonly sets: ReadonlyArray<string>;
}

const USED =
  /addFor\([^,]+,\s*"([a-z\d-]+)"|"(?:\.\.\/)+abilities\/([a-z\d-]+)\//gu;
const SET = /^abilities\/([^/]+)\//u;
/** A change here can change only what the tests of the repository say, and not those of a package. */
const SMALL = /^docs\/|\.md$|^tests\/[^/]+\.test\.ts$/u;

/** The sets that the text of a test adds or imports. Those of `.agents/abilities` are not sets. */
export const setsIn = (text: string) =>
  Array.from(
    text.matchAll(USED),
    ([, added, imported = ""]) => added ?? imported,
  );

/**
 * The tests that a change can break. For a change of a set, these are all that use it, and those of the
 * whole repository, which use no set. After any other change, it is all of them.
 */
export const affectedBy = (
  changed: ReadonlyArray<string>,
  tests: ReadonlyArray<Tests>,
) => {
  const sets = changed.flatMap((file) => SET.exec(file)?.[1] ?? []);
  const isSmall = changed.every((file) => SET.test(file) || SMALL.test(file));
  return tests
    .filter(
      ({ file, sets: own }) =>
        !isSmall ||
        changed.includes(file) ||
        own.some((set) => sets.includes(set)) ||
        (file.startsWith("tests/") && own.length === 0),
    )
    .map(({ file }) => file);
};
