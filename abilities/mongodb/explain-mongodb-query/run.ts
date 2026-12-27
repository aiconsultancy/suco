import { askMongodb } from "../_mongodb/ask.ts";
import { ExplainMongodbQuery } from "./contract.ts";

/** A stage that writes can only be the last one, so with `$match` after it the server refuses it. */
const PROGRAM = `
const aggregate = {
  aggregate: input.collection,
  pipeline: [...query.pipeline, { $match: {} }],
  cursor: {},
};
const explain = (verbosity) => {
  const reply = db.runCommand({ explain: aggregate, verbosity, maxTimeMS: input.time });
  return JSON.parse(EJSON.stringify(reply, { relaxed: true }));
};
// With shards, each server has stages of its own, and one puts them together. Some stages have others inside.
const stagesIn = (part, isInside) => {
  if (part.shards) {
    const parts = [...Object.values(part.shards), part.splitPipeline?.mergerPart ?? []];
    return parts.flatMap((one) => stagesIn(one, isInside));
  }
  const stages = part.stages ?? (Array.isArray(part) ? part : [{ $cursor: part }]);
  return stages.flatMap((stage) => {
    const inside = [stage.$unionWith?.pipeline ?? [], ...Object.values(stage.$facet ?? {})];
    return [{ ...stage, isInside }, ...inside.flatMap((one) => stagesIn(one, true))];
  });
};
let stages = stagesIn(explain("queryPlanner"), false);
// A number that MongoDB does not give stays null. Null and 2 are 2.
const numbers = { docsExamined: null, keysExamined: null, returned: null, milliseconds: null };
try {
  stages = stagesIn(explain("executionStats"), false);
  for (const stage of stages) {
    const stats = stage.$cursor?.executionStats;
    const read = stats ?? stage;
    if ("totalDocsExamined" in read) {
      numbers.docsExamined += read.totalDocsExamined;
      numbers.keysExamined += read.totalKeysExamined;
    }
    if (stats) numbers.returned += stats.nReturned;
    // The time of the others is already in it.
    if (stats && !stage.isInside) {
      numbers.milliseconds = Math.max(numbers.milliseconds, stats.executionTimeMillis);
    }
  }
} catch (cause) {
  if (cause.codeName !== "MaxTimeMSExpired") throw cause;
}
const plan = stages.map((stage) => {
  const best = stage.$cursor?.queryPlanner?.winningPlan;
  const [name] = Object.keys(stage);
  const { collectionScans, indexesUsed } = stage;
  return best?.queryPlan ?? best ?? (indexesUsed ? { stage: name, collectionScans, indexesUsed } : name);
});
print(JSON.stringify({ plan, ...numbers }));
`;

export const ExplainMongodbQueryImplementation = ExplainMongodbQuery.implement(
  askMongodb(ExplainMongodbQuery.contract.output, PROGRAM),
);
