import { Effect, Schema } from "effect";
import { makeExecute } from "suco/commands";

const LONGEST = 2000;
const SECONDS = 120;
const INSTALL = "Could not run aws. Install the AWS CLI";
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));

export const Region = Schema.String.check(
  Schema.isPattern(/^[a-z]+(?:-[a-z]+)+-\d+$/u),
);
/** What each input has. */
export const PROFILE = {
  profile: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[^\p{Cc}\u2028\u2029]+$/u)).annotate(
      {
        description: "A profile of the AWS CLI. Default: the one that it takes",
      },
    ),
  ),
};

/** `reason` has the words of `aws`. */
export class AwsFailed extends Schema.TaggedError<AwsFailed>()("AwsFailed", {
  reason: Schema.String,
  account: Schema.optionalKey(Schema.String),
  region: Schema.optionalKey(Schema.String),
}) {}

/** One limit for all that a call of an ability does. */
export const inTime = Effect.timeoutOrElse({
  duration: `${SECONDS} seconds`,
  orElse: () =>
    AwsFailed.make({
      reason: `No answer in ${SECONDS} seconds. Ask for less, such as a shorter time or fewer regions`,
    }),
});

interface Question<A> {
  readonly region: string;
  /** With its flags. Nothing of an input can be here. */
  readonly command: string;
  /** What to take from the answer, in JMESPath. */
  readonly query: string;
  readonly answer: Schema.Codec<A, unknown>;
  readonly input?: Schema.JsonObject;
}

/** Make a function that signs in, and gives the account and a function that asks it something. */
export const makeConnect = Effect.map(makeExecute, (execute) =>
  Effect.fnUntraced(function* (profile: string | undefined, home: string) {
    const askAs = (at: { readonly account?: string }) =>
      Effect.fnUntraced(
        function* <A>(question: Question<A>) {
          const { region, command, query, answer, input = {} } = question;
          const { exitCode, stdout, stderr } = yield* execute(
            "aws",
            [
              ...command.split(" "),
              // Inside of JSON, no text can be a flag, a file or an address.
              "--cli-input-json",
              yield* encode(input),
              `--region=${region}`,
              `--query=${query}`,
              "--output=json",
              "--no-cli-pager",
              "--no-cli-auto-prompt",
              "--cli-connect-timeout=10",
              "--cli-read-timeout=30",
              // Keys in the variables are stronger than AWS_PROFILE, but not than this.
              ...(profile === undefined ? [] : [`--profile=${profile}`]),
            ],
            // Each request to Cost Explorer costs money, so it is never sent again.
            {
              env: {
                AWS_MAX_ATTEMPTS: command.startsWith("ce ") ? "1" : "2",
                AWS_RETRY_MODE: "standard",
              },
            },
          );
          return exitCode === 0
            ? yield* Schema.decodeEffect(Schema.fromJsonString(answer))(stdout)
            : yield* Effect.fail(
                stderr.trim() || `aws exited with code ${exitCode}`,
              );
        },
        (self, { region }) =>
          self.pipe(
            Effect.catchTags({
              CommandFailed: ({ reason }) =>
                Effect.fail(reason.startsWith("NotFound") ? INSTALL : reason),
              SchemaError: ({ message }) =>
                Effect.fail(`Suco cannot read the answer: ${message}`),
            }),
            Effect.mapError((all) => {
              const reason = all.slice(0, LONGEST);
              return AwsFailed.make({ reason, region, ...at });
            }),
          ),
      );
    const account = yield* askAs({})({
      region: home,
      command: "sts get-caller-identity",
      query: "Account",
      answer: Schema.String,
    });
    return { account, ask: askAs({ account }) };
  }),
);
