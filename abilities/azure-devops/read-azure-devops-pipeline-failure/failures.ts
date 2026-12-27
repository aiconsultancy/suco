import { Order, Schema } from "effect";
import { maybe } from "../_azure-devops/index.ts";

const { Array, Int, String, Struct } = Schema;

const Issue = Struct({
  type: String,
  message: maybe(String),
  data: maybe(Struct({ logFileLineNumber: maybe(String) })),
});
/** A stage, a job or a step. Each has the one around it as its parent. */
export const Part = Struct({
  id: String,
  parentId: maybe(String),
  type: String,
  name: String,
  finishTime: maybe(String),
  result: maybe(String),
  /** Azure Pipelines keeps only the first 10 errors, but counts them all. */
  errorCount: maybe(Int),
  issues: maybe(Array(Issue)),
  log: maybe(Struct({ id: Int })),
});
export type Part = typeof Part.Type;

export const errorsOf = ({ issues }: Part) =>
  (issues ?? []).filter(({ type }) => type === "error");
const isBad = (part: Part) =>
  ["failed", "canceled", "abandoned"].includes(part.result ?? "") ||
  // It may fail, and the pipeline goes on.
  (part.result === "succeededWithIssues" && errorsOf(part).length > 0);

/** What went wrong in a run, the first one first. */
export const failuresIn = (parts: ReadonlyArray<Part>) => {
  const byId = new Map(parts.map((part) => [part.id, part]));
  const namesOf = (id: string | null | undefined): ReadonlyArray<string> => {
    const part = byId.get(id ?? "");
    if (part === undefined) {
      return [];
    }
    // A phase has the name of its job, and a stage without a name has this one.
    const isNamed = part.type !== "Phase" && part.name !== "__default";
    return [...namesOf(part.parentId), ...(isNamed ? [part.name] : [])];
  };
  const bad = parts.filter(isBad);
  const around = new Set(bad.map(({ parentId }) => parentId));
  return (
    bad
      // A job has only errors of its own, such as that its time was up.
      .filter((part) => !around.has(part.id) || errorsOf(part).length > 0)
      .toSorted(Order.mapInput(Order.String, (part) => part.finishTime ?? "9"))
      .map((part) => ({ part, name: namesOf(part.id).join(" / ") }))
  );
};
