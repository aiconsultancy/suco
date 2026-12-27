import { Effect, Schedule, Schema } from "effect";
import { makeExecute } from "suco/commands";
import { hide } from "./clean.ts";

/** Only for the calls of Suco: no telemetry, no question, and `az` installs nothing. */
const QUIET = {
  AZURE_CORE_COLLECT_TELEMETRY: "no",
  AZURE_CORE_SURVEY_MESSAGE: "no",
  AZURE_EXTENSION_USE_DYNAMIC_INSTALL: "no",
};
const { Array, optionalKey, String, Struct } = Schema;
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

/** `reason` has the words of `az` or of Azure. */
export class AzureFailed extends Schema.TaggedError<AzureFailed>()(
  "AzureFailed",
  { reason: String },
) {}

const SUBSCRIPTION = { id: String, name: String };
const Account = Struct({ ...SUBSCRIPTION, tenantId: String });
export type Account = typeof Account.Type;
/** The input and the output of what looks in more than one subscription. */
export const WHERE = {
  subscriptions: optionalKey(
    Schema.UniqueArray(String).check(Schema.isMinLength(1)).annotate({
      description: "Their IDs. Default: all that `az account list` knows",
    }),
  ),
};
export const LOOKED = {
  subscriptions: Array(Struct(SUBSCRIPTION)),
  unreadable: Array(Struct({ ...SUBSCRIPTION, reason: String })).annotate({
    description: "Nobody knows all that is there, and why",
  }),
};

/** One limit for all that a call of an ability does. */
export const inTime = Effect.timeoutOrElse({
  duration: "120 seconds",
  orElse: () =>
    AzureFailed.make({
      reason:
        "No answer in 120 seconds. Ask for less, such as fewer subscriptions or a shorter time",
    }),
});

/** Make a function that asks `az`. With a body, it is a POST that changes nothing, with the sign-in of `az`. */
export const makeAz = Effect.map(makeExecute, (execute) =>
  Effect.fnUntraced(
    function* <A>(
      answer: Schema.Codec<A, unknown>,
      args: ReadonlyArray<string>,
      body?: Schema.JsonObject,
    ) {
      // The value starts with `{`, so nothing in it can be a flag or the name of a file.
      const post = body && ["--method=post", `--body=${yield* encode(body)}`];
      const { exitCode, stdout, stderr } = yield* execute(
        "az",
        [...args, ...(post ?? []), "--output=json", "--only-show-errors"],
        { env: QUIET },
      );
      return exitCode === 0
        ? yield* Schema.decodeEffect(Schema.fromJsonString(answer))(stdout)
        : yield* Effect.fail(stderr.trim() || `az gave the code ${exitCode}`);
    },
    Effect.catchTags({
      CommandFailed: ({ reason }) =>
        Effect.fail(
          reason.startsWith("NotFound") ? "Install the Azure CLI, az" : reason,
        ),
      SchemaError: ({ message }) =>
        Effect.fail(`Suco cannot read the answer: ${message}`),
    }),
    Effect.retry({
      while: (reason) => reason.startsWith("ERROR: Too Many Requests("),
      schedule: Schedule.spaced("15 seconds"),
      times: 4,
    }),
    Effect.mapError((reason) =>
      AzureFailed.make({ reason: hide(reason).slice(0, 2000) }),
    ),
  ),
);

/** The subscriptions with these IDs, or all that `az` knows. */
export const findAccounts = Effect.fnUntraced(function* (
  az: Effect.Success<typeof makeAz>,
  ids?: ReadonlyArray<string>,
) {
  const all = yield* az(Array(Account), ["account", "list", "--all"]);
  const found = all.filter(({ id }) => ids?.includes(id) ?? true);
  return found.length < (ids?.length ?? 1)
    ? yield* AzureFailed.make({
        reason:
          "`az account list --all` does not have these subscriptions, or it is empty. Sign in with `az login`, or name others",
      })
    : found;
});

/** Ask about each. If nobody knows the answer for any of them, it is an error. */
export const askEach = Effect.fnUntraced(function* <One extends object, A>(
  all: ReadonlyArray<One>,
  ask: (one: One) => Effect.Effect<A, AzureFailed>,
) {
  const [answers, unreadable] = yield* Effect.partition(
    all,
    (one) =>
      ask(one).pipe(Effect.mapError(({ reason }) => ({ ...one, reason }))),
    { concurrency: 3 },
  );
  return unreadable[0] && answers.length === 0
    ? yield* AzureFailed.make({ reason: unreadable[0].reason })
    : { answers, unreadable };
});
