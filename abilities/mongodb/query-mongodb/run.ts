import { askMongodb } from "../_mongodb/ask.ts";
import { LONGEST, MOST, QueryMongodb } from "./contract.ts";

/** A stage that writes can only be the last one, so with `$limit` after it the server refuses it. */
const PROGRAM = `
const { limit = 100 } = input;
const cursor = db.getCollection(input.collection).aggregate(
  [...query.pipeline, { $limit: limit + 1 }],
  { maxTimeMS: input.time },
);
const shorten = (value, cut) => {
  const type = typeOf(value);
  if (type === "Array") return value.map((one) => shorten(one, cut));
  if (type === "Object") {
    return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, shorten(one, cut)]));
  }
  if (type === "String" && value.length > ${LONGEST}) {
    cut();
    return value.slice(0, ${LONGEST}).toWellFormed();
  }
  if (type === "Binary" && value.length() > ${LONGEST}) {
    cut();
    return { $binary: { size: value.length() } };
  }
  return EJSON.serialize({ value }, { relaxed: true }).value;
};
const documents = [], truncated = new Set();
let size = 0, more = false;
while (!more && cursor.hasNext()) {
  const fields = new Set();
  const document = Object.fromEntries(
    Object.entries(cursor.next()).map(([field, value]) => [field, shorten(value, () => fields.add(field))]),
  );
  size += JSON.stringify(document).length;
  more = documents.length === limit || size > ${MOST};
  if (!more) {
    documents.push(document);
    for (const field of fields) truncated.add(field);
  }
}
if (more && documents.length === 0) {
  throw new Error("The first document has " + size + " characters. Take only some of its fields with $project");
}
print(JSON.stringify({ documents, more, truncated: [...truncated] }));
`;

export const QueryMongodbImplementation = QueryMongodb.implement(
  askMongodb(QueryMongodb.contract.output, PROGRAM),
);
