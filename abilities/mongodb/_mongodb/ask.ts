import { Duration, Effect, Redacted, Schema } from "effect";
import type { SecretMissing } from "suco";
import { makeExecute } from "suco/commands";
import { MongodbFailed, type where } from "./contract.ts";

const failed = (reason: string) =>
  MongodbFailed.make({ reason: reason.slice(0, 2000) });

const ENV = {
  // In its home folder, it would write a log with each question, and tell MongoDB how somebody uses it.
  HOME: "/dev/null",
  // The secret can have the passwords of other databases.
  SUCO_MONGODB: undefined,
};
const TYPES =
  "Array Binary Boolean BSONRegExp BSONSymbol Code Date DBRef Decimal128 Double Int32 Long MaxKey MinKey Null Number Object ObjectId RegExp String Timestamp Undefined";
/**
 * What `mongosh` runs. In `query`, each value has its type of MongoDB. All digits of a `Long` stay, in
 * both directions. The last line has the output, or a text that says what went wrong.
 */
const aroundOf = (program: string) => `
let isConnecting = false;
try {
const text = require("node:fs").readFileSync(0, "utf8");
const input = JSON.parse(text);
const query = EJSON.parse(text, { relaxed: false });
Long.prototype.toExtendedJSON = function () {
  const number = this.toNumber();
  return Number.isSafeInteger(number) ? number : { $numberLong: this.toString() };
};
// It is never from the document, which can have a field with the name _bsontype.
const typeOf = (value) => {
  const type = Object.getPrototypeOf(Object(value))._bsontype ?? Object.prototype.toString.call(value).slice(8, -1);
  return "${TYPES}".split(" ").includes(type) ? type : "Other";
};
isConnecting = true;
db = connect(input.address);
isConnecting = false;
const found = db.getCollectionInfos(
  input.collection ? { name: input.collection } : {},
  { nameOnly: true, authorizedCollections: true },
);
if (input.collection && found.length === 0) {
  throw new Error("There is no collection or view with the name " + input.collection);
}
${program}
} catch (cause) {
  // What reads the address can repeat a part of it. A server or the network does not have it.
  const isSafe = !isConnecting || /^Mongo(Server|Network)/.test(cause.name);
  print(JSON.stringify(isSafe ? cause.message : "mongosh cannot use the address in SUCO_MONGODB: " + (cause.code ?? cause.name)));
}
`;
const JAVASCRIPT = /"\$(?:where|function|accumulator|_internal\w*)":/u;

const ADDRESS =
  /^(?:([\w-]+)=)?(mongodb(?:\+srv)?:\/\/[^\s/]+\/[^\s/?,@]+(?:\?(?!\S*:\/\/)\S*)?)$/u;
const addressOf = (secret: string, database: string | undefined) => {
  const all = secret
    .trim()
    .split(/\s+/u)
    .map((part) => ADDRESS.exec(part));
  if (all.includes(null)) {
    return failed(
      "SUCO_MONGODB must be mongodb://user:<password>@host/database. For more than one, use name=address, with a space between two.",
    );
  }
  const [one, other] = all.filter(
    (entry) => database === undefined || entry?.[1] === database,
  );
  const names = all.map((entry) => entry?.[1] ?? "one without a name");
  return one?.[2] && !other
    ? Effect.succeed(one[2])
    : failed(
        `Give the name of one database. SUCO_MONGODB has ${names.join(", ")}`,
      );
};

const Input = Schema.fromJsonString(Schema.Json);
type Where = Schema.Struct.Type<typeof where>;
type Secret = Effect.Effect<Redacted.Redacted, SecretMissing>;
type Settings = { readonly secrets: { readonly SUCO_MONGODB: Secret } };

/** Make a handler that runs a program in `mongosh`. The last line that it prints is the output. */
export const askMongodb = <A>(
  output: Schema.Codec<A, unknown>,
  program: string,
) =>
  Effect.map(makeExecute, (execute) =>
    Effect.fnUntraced(function* (
      { database, timeoutSeconds = 30, ...input }: Where,
      { secrets }: Settings,
    ) {
      const all = Redacted.value(yield* secrets.SUCO_MONGODB);
      const address = yield* addressOf(all, database);

      return yield* Effect.gen(function* () {
        const time = timeoutSeconds * 1000;
        const stdin = yield* Schema.encodeUnknownEffect(Input)({
          ...input,
          address,
          time,
        });
        if (JAVASCRIPT.test(stdin)) {
          return yield* failed(
            "Use no JavaScript, such as `$function`. The server does not stop it when the time is up.",
          );
        }
        const { exitCode, stdout } = yield* execute(
          "mongosh",
          ["--nodb", "--norc", "--quiet", "--eval", aroundOf(program)],
          { stdin, env: ENV },
        );
        // Its `stderr` could have the address.
        if (exitCode !== 0) {
          return yield* failed(
            `mongosh ended with ${String(exitCode)}. Look if \`mongosh --version\` works`,
          );
        }
        const answer = yield* Schema.decodeEffect(
          Schema.fromJsonString(Schema.Union([Schema.String, output])),
        )(stdout.trim().split("\n").at(-1) ?? "");
        return typeof answer === "string" ? yield* failed(answer) : answer;
      }).pipe(
        Effect.catchTags({
          CommandFailed: ({ reason }) =>
            failed(
              reason.startsWith("NotFound")
                ? "Install mongosh, the MongoDB Shell"
                : reason.replace(/\n[^]*/u, ""),
            ),
          SchemaError: ({ message }) => failed(message),
        }),
        // The server says more than this, so its own limit comes first.
        Effect.timeoutOrElse({
          duration: Duration.seconds(timeoutSeconds + 5),
          orElse: () =>
            failed(`No answer in ${String(timeoutSeconds)} seconds`),
        }),
      );
    }),
  );
