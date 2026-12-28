import { Array, SchemaIssue } from "effect";

type Issue = SchemaIssue.Issue;

/** The key that says which kind of step it is. */
const KINDS: ReadonlyArray<PropertyKey> = ["run", "each", "match", "fail"];

/** Whether this is about a kind of step that the author did not write. */
const isOfOtherKind = (issue: Issue) =>
  issue._tag === "Composite" &&
  issue.issues.some(
    (part) =>
      part._tag === "Pointer" &&
      part.issue._tag === "MissingKey" &&
      part.path.some((key) => KINDS.includes(key)),
  );

/** Leave out the issues that exist only because Suco also tried the other kinds of step. */
const relevant = (issue: Issue): Issue => {
  if (issue._tag === "Pointer") {
    return new SchemaIssue.Pointer(issue.path, relevant(issue.issue));
  }
  if (issue._tag === "Composite") {
    return new SchemaIssue.Composite(
      issue.ast,
      Array.map(issue.issues, relevant),
    );
  }
  if (issue._tag !== "AnyOf" || issue.issues.length === 0) {
    return issue;
  }
  const [first, ...others] = issue.issues.filter((one) => !isOfOtherKind(one));
  if (first === undefined) {
    return new SchemaIssue.InvalidValue({
      message: `a step has one of ${KINDS.join(", ")}`,
    });
  }
  return others.length === 0
    ? relevant(first)
    : new SchemaIssue.AnyOf(issue.ast, [first, ...others].map(relevant));
};

const format = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => {
    if (issue._tag === "UnexpectedKey") {
      return "Suco does not know this here";
    }
    return issue._tag === "MissingKey"
      ? "this is missing"
      : SchemaIssue.defaultLeafHook(issue);
  },
});

/** A place such as `steps[0].with`. For the whole file, it is empty. */
const placeOf = (path: ReadonlyArray<unknown>) =>
  path
    .map((key) => (typeof key === "number" ? `[${key}]` : `.${String(key)}`))
    .join("")
    .replace(/^\./u, "");

/**
 * What is wrong with the form of a file. Each problem starts with its place, as in the check of the
 * types.
 */
export const problemsIn = (issue: Issue) => {
  const problems = format(relevant(issue)).issues.map(
    ({ path = [], message }) =>
      path.length === 0 ? message : `${placeOf(path)}: ${message}`,
  );
  return Array.isArrayNonEmpty(problems)
    ? problems
    : Array.of(SchemaIssue.makeFormatterDefault()(issue));
};
