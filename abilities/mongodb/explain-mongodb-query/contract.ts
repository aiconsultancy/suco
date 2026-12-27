import { Schema } from "effect";
import { Ability } from "suco";
import { MONGODB, question } from "../_mongodb/contract.ts";

const Count = Schema.NullOr(Schema.Int);

export class ExplainMongodbQuery extends Ability("explain-mongodb-query", {
  description:
    "Why is this MongoDB aggregation slow? Gives the plan of the database for it, for example if it uses an index, and how many documents it had to read. For these numbers it runs the whole pipeline, but gives no documents. If your query has a limit, put `$limit` into the pipeline.",
  effect: "reads",
  input: question,
  output: {
    plan: Schema.Array(Schema.Json).annotate({
      description:
        "How MongoDB finds the documents, and then the other stages, with the plan of each `$unionWith`. With shards, one after the other. COLLSCAN reads the whole collection, and so do `collectionScans`",
    }),
    docsExamined: Count.annotate({
      description:
        "Each number is null if MongoDB does not give it, for example because the time was up",
    }),
    keysExamined: Count,
    returned: Count.annotate({
      description: "What all plans gave to the other stages",
    }),
    milliseconds: Count,
  },
  ...MONGODB,
}) {}
