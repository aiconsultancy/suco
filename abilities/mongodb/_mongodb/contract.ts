import { Schema } from "effect";
import { SecretMissing } from "suco";

const { Array, Int, JsonObject, NonEmptyString, optionalKey, String } = Schema;

/** `reason` has the words of MongoDB or `mongosh`. */
export class MongodbFailed extends Schema.TaggedError<MongodbFailed>()(
  "MongodbFailed",
  { reason: String },
) {}

/** What each contract needs. */
export const MONGODB = {
  errors: [SecretMissing, MongodbFailed],
  secrets: {
    SUCO_MONGODB:
      "the address of a MongoDB database, such as mongodb+srv://reader:<password>@cluster.example.net/shop",
  },
} as const;
export const where = {
  database: optionalKey(
    NonEmptyString.annotate({
      description:
        "Its name, if SUCO_MONGODB has more than one. Without it, the error says their names",
    }),
  ),
  timeoutSeconds: optionalKey(
    Int.check(Schema.isBetween({ minimum: 1, maximum: 300 })).annotate({
      description: "Default: 30. The server stops the work then too",
    }),
  ),
};
export const question = {
  ...where,
  collection: NonEmptyString.annotate({
    description: "The exact name of a collection or a view",
  }),
  pipeline: Array(JsonObject).annotate({
    description:
      'The stages of an aggregation, such as [{"$match":{"status":"open"}},{"$sort":{"createdAt":-1}}]. Without a stage, it takes all documents. If a field has an ObjectId or a date, a text finds nothing: write {"$oid":"65a0..."} or {"$date":"2026-01-15T10:30:00Z"}',
  }),
};
