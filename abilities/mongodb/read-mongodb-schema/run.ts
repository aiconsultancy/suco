import { askMongodb } from "../_mongodb/ask.ts";
import { MOST, ReadMongodbSchema, SAMPLE } from "./contract.ts";

const PROGRAM = `
const all = found
  .map(({ name, type }) => ({ name, kind: type }))
  .filter(({ name }) => input.collection || !name.startsWith("system."))
  .sort((one, other) => (one.name < other.name ? -1 : 1));
const fields = new Map();
const look = (value, path, sample) => {
  const type = typeOf(value);
  const field = fields.get(path) ?? { types: new Set(), samples: new Set() };
  fields.set(path, field);
  field.types.add(type);
  field.samples.add(sample);
  if (type === "Array") for (const one of value) look(one, path + "[]", sample);
  if (type === "Object") {
    for (const [name, one] of Object.entries(value)) look(one, path ? path + "." + name : name, sample);
  }
};
const answer = { collections: all.slice(0, ${MOST}) };
if (input.collection) {
  const collection = db.getCollection(input.collection);
  const options = { maxTimeMS: input.time };
  const isView = all[0].kind === "view";
  const samples = collection.aggregate([{ $sample: { size: ${SAMPLE} } }], options).toArray();
  for (const [sample, document] of samples.entries()) look(document, "", sample);
  fields.delete("");
  answer.details = {
    documents: isView ? null : collection.estimatedDocumentCount(options),
    indexes: isView ? [] : collection.getIndexes(),
    sampled: samples.length,
    fields: [...fields]
      .map(([path, { types, samples }]) => ({ path, types: [...types], found: samples.size }))
      .sort((one, other) => other.found - one.found)
      .slice(0, ${MOST}),
  };
}
answer.more = all.length > ${MOST} || fields.size > ${MOST};
print(EJSON.stringify(answer));
`;

export const ReadMongodbSchemaImplementation = ReadMongodbSchema.implement(
  askMongodb(ReadMongodbSchema.contract.output, PROGRAM),
);
