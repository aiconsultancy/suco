import {
  Config,
  Effect,
  FileSystem,
  Option,
  Path,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { UserDirectories } from "effect/persistence";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { SubspaceNotConnected } from "../errors.ts";

/** Where Subspace is, and a token for one request. */
export interface Connection {
  readonly origin: string;
  readonly token: Redacted.Redacted;
}

/** The helper of Subspace asks the network, and gives up after 15 seconds. */
const TIMEOUT = "20 seconds";

const NOT_SET_UP =
  "Subspace is not set up on this computer. Install the plugin of https://github.com/aiconsultancy/subspace and ask your agent to connect to Subspace, or set SUBSPACE_TOKEN and SUBSPACE_API_URL.";

/**
 * Subspace signs in with its own helper, in one of four ways. With a paired
 * computer, a token works for one request only, so the helper signs each of them.
 * It prints its command line help if its path is an argument, so that is a variable.
 */
const SIGN_IN = `
  import { pathToFileURL } from "node:url";
  const helper = await import(pathToFileURL(process.env.SUCO_SUBSPACE_HELPER).href);
  try {
    const settings = await helper.loadSettings();
    const token = await helper.accessToken(settings);
    console.log(JSON.stringify({ origin: settings.apiUrl, token }));
  } catch (error) {
    console.error(error instanceof helper.TokenError ? error.message : "The helper of Subspace failed");
    process.exitCode = 1;
  }
`;

const SignedIn = Schema.fromJsonString(
  Schema.Struct({
    origin: Schema.String,
    token: Schema.RedactedFromValue(Schema.String),
  }),
);

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/u;

/** Do not send a token over a network that others can read. */
const originOf = (address: string) => {
  const url = URL.parse(address);
  return url !== null &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" && LOOPBACK.test(url.hostname)))
    ? Effect.succeed(url.origin)
    : SubspaceNotConnected.make({
        reason:
          "The address of Subspace must start with https, or be one of this computer",
      });
};

const connectTo = (address: string, token: Redacted.Redacted) =>
  Effect.map(originOf(address), (origin): Connection => ({ origin, token }));

/** Get a connection for the next request. The user must give the token and the address. */
export const connectWithToken = Config.String("SUBSPACE_API_URL").pipe(
  Config.option,
  Effect.map(
    (address) => (token: Option.Option<Redacted.Redacted>) =>
      Option.match(Option.all([address, token]), {
        onNone: () =>
          SubspaceNotConnected.make({
            reason:
              "Set SUBSPACE_TOKEN and SUBSPACE_API_URL to use Subspace here.",
          }),
        onSome: ([url, own]) => connectTo(url, own),
      }),
  ),
);

/** Get a connection for the next request, with the token of the user if there is one. */
export const signInToSubspace = Effect.gen(function* () {
  // Only for a token of the user. The helper of Subspace knows its own address.
  const url = yield* Config.String("SUBSPACE_API_URL").pipe(
    Config.withDefault("http://127.0.0.1:3000"),
  );
  const chosenHome = yield* Config.String("SUBSPACE_HOME").pipe(Config.option);
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // oxlint-disable-next-line effecttsgo/unstable-api-usage -- it knows the home directory of each OS, and the Effect version is pinned
  const { home } = UserDirectories.make();

  const failed = (reason: string) => SubspaceNotConnected.make({ reason });

  const helper = Option.match(chosenHome, {
    onNone: () => Effect.map(home, (own) => paths.join(own, ".subspace")),
    onSome: Effect.succeed,
  }).pipe(
    Effect.map((own) => paths.join(own, "bin", "subspace_token.mjs")),
    Effect.tap((path) => fs.access(path)),
    Effect.mapError(() => failed(NOT_SET_UP)),
  );

  const signIn = Effect.gen(function* () {
    const { stdout, stderr, exitCode } = yield* spawner.spawn(
      ChildProcess.make("node", ["--input-type=module", "--eval", SIGN_IN], {
        env: { SUCO_SUBSPACE_HELPER: yield* helper },
        extendEnv: true,
        stdin: "ignore",
      }),
    );
    const [output, problem, code] = yield* Effect.all(
      [
        stdout.pipe(Stream.decodeText, Stream.mkString),
        stderr.pipe(Stream.decodeText, Stream.mkString),
        exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (code !== 0) {
      return yield* failed(problem.trim());
    }
    const { origin, token } = yield* Schema.decodeEffect(SignedIn)(output);
    const connection: Connection = { origin: yield* originOf(origin), token };
    return connection;
  }).pipe(
    Effect.scoped,
    Effect.timeout(TIMEOUT),
    Effect.catchTags({
      PlatformError: ({ message }) =>
        failed(
          `Node.js, which signs in to Subspace, did not start: ${message}`,
        ),
      // The cause can have the token in it.
      SchemaError: () => failed("The helper of Subspace gave no token"),
      TimeoutError: () => failed(`Subspace did not sign in after ${TIMEOUT}`),
    }),
  );

  return (token: Option.Option<Redacted.Redacted>) =>
    Option.match(token, {
      onNone: () => signIn,
      onSome: (own) => connectTo(url, own),
    });
});
