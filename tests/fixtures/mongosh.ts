/**
 * A small imitation of `mongosh`, which `tests/mongodb.test.ts` starts as a program. It runs the
 * program after `--eval` with the parts of `mongosh` that Suco uses, and with a database from the file
 * in its first argument. What it got is in the log beside this file.
 */
import { appendFileSync, readFileSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { Predicate, Schema } from "effect";

type Json = Schema.Json;
type Fields = Readonly<Record<string, unknown>>;
export interface World {
  /** What it says on stderr before it ends at once. */
  readonly crash?: string;
  /** The error of `connect`. */
  readonly refusal?: { readonly name: string; readonly message: string };
  /** It says nothing, and lives on. */
  readonly isSilent?: boolean;
  readonly collections?: Readonly<
    Record<
      string,
      { readonly type?: string; readonly documents?: ReadonlyArray<Json> }
    >
  >;
  /** The replies to `explain`, by its verbosity. A text is the name of an error. */
  readonly explain?: Readonly<Record<string, Json>>;
}

class Long {
  readonly #digits: string;
  get _bsontype() {
    return "Long";
  }
  constructor(digits: string) {
    this.#digits = digits;
  }
  toNumber() {
    return Number(this.#digits);
  }
  toString() {
    return this.#digits;
  }
  /** The real one loses digits here too. */
  toExtendedJSON(): unknown {
    return this.toNumber();
  }
}
class ObjectId {
  readonly #digits: string;
  get _bsontype() {
    return "ObjectId";
  }
  constructor(digits: string) {
    this.#digits = digits;
  }
  toExtendedJSON() {
    return { $oid: this.#digits };
  }
}

class Binary {
  readonly #base64: string;
  get _bsontype() {
    return "Binary";
  }
  constructor(base64: string) {
    this.#base64 = base64;
  }
  length() {
    return Buffer.from(this.#base64, "base64").length;
  }
  toExtendedJSON() {
    return { $binary: { base64: this.#base64, subType: "00" } };
  }
}

const isFields = (value: unknown): value is Fields =>
  Predicate.isObject(value) && !Array.isArray(value);
const typed = (value: unknown, relaxed: boolean): unknown => {
  if (Array.isArray(value)) {
    return value.map((one) => typed(one, relaxed));
  }
  if (!isFields(value)) {
    return value;
  }
  const { $numberLong, $oid, $date, $binary } = value;
  if (typeof $numberLong === "string") {
    return relaxed ? Number($numberLong) : new Long($numberLong);
  }
  if (typeof $oid === "string") {
    if ($oid.length !== 24) {
      throw new Error("input must be a 24 character hex string");
    }
    return new ObjectId($oid);
  }
  if (isFields($binary)) {
    return new Binary(String($binary["base64"]));
  }
  return typeof $date === "string"
    ? new Date($date)
    : Object.fromEntries(
        Object.entries(value).map(([name, one]) => [name, typed(one, relaxed)]),
      );
};
const plain = (value: unknown): unknown => {
  if (value instanceof Date) {
    return { $date: value.toISOString() };
  }
  if (
    value instanceof Long ||
    value instanceof ObjectId ||
    value instanceof Binary
  ) {
    return value.toExtendedJSON();
  }
  // The real one takes such a document for a value of its own.
  if (isFields(value) && "_bsontype" in value) {
    throw new Error("Unsupported BSON version");
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  return isFields(value)
    ? Object.fromEntries(
        Object.entries(value).map(([name, one]) => [name, plain(one)]),
      )
    : value;
};
const EJSON = {
  parse: (text: string, { relaxed = true } = {}) =>
    typed(JSON.parse(text), relaxed),
  stringify: (
    value: unknown,
    replacer?: (this: unknown, name: string, value: unknown) => unknown,
  ) => JSON.stringify(plain(value), replacer),
  serialize: plain,
};

const [, , file = "", ...args] = process.argv;
const world: World = JSON.parse(readFileSync(file, "utf8"));
const log = (entry: Fields) => {
  appendFileSync(`${file}.log`, `${JSON.stringify(plain(entry))}\n`);
};
const { HOME, SUCO_MONGODB = null } = process.env;
log({ args, HOME, SUCO_MONGODB });

const refuse = (message: string, codeName = "") =>
  Object.assign(new Error(message), { name: "MongoServerError", codeName });
/** The real server refuses such a stage too if another one comes after it. */
const send = (
  collection: string,
  pipeline: ReadonlyArray<Fields>,
  maxTimeMS?: number,
) => {
  log({ collection, pipeline, maxTimeMS });
  for (const [at, stage] of pipeline.entries()) {
    const [name = ""] = Object.keys(stage);
    if (name === "$out" || name === "$merge") {
      if (at < pipeline.length - 1) {
        throw refuse(`${name} can only be the final stage in the pipeline`);
      }
      log({ wrote: name });
    }
  }
};
const collections = world.collections ?? {};
const db = {
  getCollectionInfos: ({ name }: { readonly name?: string }) =>
    Object.entries(collections)
      .filter(([one]) => name === undefined || one === name)
      .map(([one, { type = "collection" }]) => ({ name: one, type })),
  getCollection: (name: string) => ({
    aggregate: (
      pipeline: ReadonlyArray<Fields>,
      { maxTimeMS }: { readonly maxTimeMS?: number } = {},
    ) => {
      send(name, pipeline, maxTimeMS);
      const limit = pipeline.at(-1)?.["$limit"];
      const documents = (collections[name]?.documents ?? [])
        .slice(0, typeof limit === "number" ? limit : undefined)
        .map((one) => typed(one, false));
      return {
        toArray: () => documents,
        hasNext: () => documents.length > 0,
        next: () => documents.shift(),
      };
    },
    estimatedDocumentCount: () => collections[name]?.documents?.length ?? 0,
    getIndexes: () => {
      if (collections[name]?.type === "view") {
        throw refuse(`${name} is a view, not a collection`);
      }
      return [{ v: 2, key: { _id: 1 }, name: "_id_" }];
    },
  }),
  runCommand: ({
    explain,
    verbosity,
    maxTimeMS,
  }: {
    readonly explain: {
      readonly aggregate: string;
      readonly pipeline: ReadonlyArray<Fields>;
    };
    readonly verbosity: string;
    readonly maxTimeMS?: number;
  }) => {
    send(explain.aggregate, explain.pipeline, maxTimeMS);
    const reply = world.explain?.[verbosity];
    if (typeof reply === "string") {
      throw refuse("The server said no", reply);
    }
    return reply;
  },
};

if (world.isSilent) {
  Bun.sleepSync(60_000);
} else if (world.crash !== undefined) {
  writeSync(2, world.crash);
  process.exitCode = 3;
} else {
  // The real one says this if it cannot write in its home folder.
  writeSync(1, "Warning: Could not access file: ENOTDIR: not a directory\n");
  try {
    runInNewContext(args.at(-1) ?? "", {
      EJSON,
      Long,
      require: createRequire(import.meta.url),
      print: (text: string) => writeSync(1, `${text}\n`),
      connect: (address: string) => {
        log({ address });
        if (world.refusal !== undefined) {
          throw Object.assign(new Error(), world.refusal);
        }
        return db;
      },
    });
  } catch (cause) {
    writeSync(2, `${String(cause)}\n`);
    process.exitCode = 1;
  }
}
