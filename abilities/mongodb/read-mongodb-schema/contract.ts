import { Schema } from "effect";
import { Ability } from "suco";
import { MONGODB, where } from "../_mongodb/contract.ts";

const { Array, Int, JsonObject, NullOr, optionalKey, String, Struct } = Schema;
export const MOST = 500;
export const SAMPLE = 100;

export class ReadMongodbSchema extends Ability("read-mongodb-schema", {
  description: `Which collections and views does a MongoDB database have, and what do the documents in one of them look like? With \`collection\`, it also gives its indexes, and the fields in ${SAMPLE} documents that MongoDB takes by chance, with their types and without a value.`,
  effect: "reads",
  input: {
    ...where,
    collection: optionalKey(
      Schema.NonEmptyString.annotate({ description: "Its exact name" }),
    ),
  },
  output: {
    collections: Array(Struct({ name: String, kind: String })),
    details: optionalKey(
      Struct({
        documents: NullOr(Int).annotate({ description: "Null for a view" }),
        indexes: Array(JsonObject),
        sampled: Int,
        fields: Array(
          Struct({
            path: String,
            types: Array(String),
            found: Int.annotate({ description: "In how many of `sampled`" }),
          }),
        ),
      }),
    ),
    more: Schema.Boolean.annotate({
      description: `True if there are more than ${MOST} collections or fields`,
    }),
  },
  ...MONGODB,
}) {}
