// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import {
  Context,
  Effect,
  Layer,
  type Option,
  type Redacted,
  Schema,
} from "effect";
import {
  HttpClient,
  HttpClientRequest,
  type HttpMethod,
  HttpIncomingMessage,
} from "effect/http";
import {
  type SubspaceNotConnected,
  SubspaceRefused,
  SubspaceUnavailable,
} from "./errors.ts";
import {
  type Connection,
  connectWithToken,
  signInToSubspace,
} from "./internal/connection.ts";

const TIMEOUT = "15 seconds";

type SubspaceError =
  | SubspaceNotConnected
  | SubspaceRefused
  | SubspaceUnavailable;

/** Subspace describes each refusal in this form. */
const Problem = Schema.Struct({ detail: Schema.String });

const Me = Schema.Struct({
  userId: Schema.String,
  kind: Schema.Literals(["human", "agent"]),
  displayName: Schema.String,
});
type Me = typeof Me.Type;

const Project = Schema.Struct({ id: Schema.String });

/**
 * Say in a text who wrote it. Agents use the account of a person, and Subspace asks
 * them to always say so. An agent with an account of its own does not.
 */
export const signed = (
  { kind, displayName }: Me,
  text: string,
  agent = "Suco",
) =>
  kind === "agent"
    ? text
    : `**On behalf of ${displayName} (${agent}):**\n\n${text}`;

type Query = Readonly<
  Record<string, string | boolean | ReadonlyArray<string> | undefined>
>;

/** Subspace as one user or agent sees it. A path has no `/api/v1`. */
interface SubspaceAccount {
  readonly get: <A, I>(
    path: string,
    answer: Schema.Codec<A, I>,
    query?: Query,
  ) => Effect.Effect<A, SubspaceError>;
  readonly send: <A, I>(
    method: "POST" | "PATCH",
    path: string,
    body: Schema.JsonObject,
    answer: Schema.Codec<A, I>,
  ) => Effect.Effect<A, SubspaceError>;
  /** The person or agent that the token is for. */
  readonly me: Effect.Effect<Me, SubspaceError>;
  /** The UUID of a project. Subspace asks for it in the body of a request. */
  readonly projectId: (project: string) => Effect.Effect<string, SubspaceError>;
}

interface SubspaceContract {
  /** Use `token`. If it is not set, use the sign-in of Subspace on this computer. */
  readonly as: (
    token: Effect.Effect<Redacted.Redacted, { readonly _tag: "SecretMissing" }>,
  ) => SubspaceAccount;
}

const clientWith = <E, R>(
  connection: Effect.Effect<
    (
      token: Option.Option<Redacted.Redacted>,
    ) => Effect.Effect<Connection, SubspaceNotConnected>,
    E,
    R
  >,
) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const connect = yield* connection;

    const failed = (reason: string) => SubspaceUnavailable.make({ reason });

    const exchange = Effect.fnUntraced(
      function* <A, I>(
        { origin, token }: Connection,
        method: HttpMethod.HttpMethod,
        path: string,
        answer: Schema.Codec<A, I>,
        {
          query = {},
          body,
        }: { readonly query?: Query; readonly body?: Schema.JsonObject },
      ) {
        const request = HttpClientRequest.make(method)(
          `${origin}/api/v1${path}`,
        ).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.setUrlParams(query),
        );
        const response = yield* http.execute(
          body === undefined
            ? request
            : yield* HttpClientRequest.bodyJson(request, body),
        );
        const { status } = response;
        if (status < 400) {
          return yield* HttpIncomingMessage.schemaBodyJson(answer)(response);
        }
        const reason = yield* HttpIncomingMessage.schemaBodyJson(Problem)(
          response,
        ).pipe(
          Effect.map(({ detail }) => detail),
          Effect.orElseSucceed(() => `HTTP ${String(status)}`),
        );
        return yield* status < 500
          ? SubspaceRefused.make({ status, reason })
          : failed(reason);
      },
      Effect.timeout(TIMEOUT),
      Effect.catchTags({
        HttpClientError: ({ message }) => failed(message),
        HttpBodyError: ({ message }) => failed(message),
        SchemaError: ({ message }) =>
          failed(`Suco does not know this answer: ${message}`),
        TimeoutError: () => failed(`Subspace did not answer in ${TIMEOUT}`),
      }),
    );

    const as: SubspaceContract["as"] = (token) => {
      const send = <A, I>(
        method: HttpMethod.HttpMethod,
        path: string,
        answer: Schema.Codec<A, I>,
        content: {
          readonly query?: Query;
          readonly body?: Schema.JsonObject;
        },
      ) =>
        Effect.option(token).pipe(
          Effect.flatMap(connect),
          Effect.flatMap((connected) =>
            exchange(connected, method, path, answer, content),
          ),
        );

      return {
        get: (path, answer, query = {}) => send("GET", path, answer, { query }),
        send: (method, path, body, answer) =>
          send(method, path, answer, { body }),
        me: send("GET", "/me", Me, {}),
        projectId: (project) =>
          send(
            "GET",
            `/projects/${encodeURIComponent(project)}`,
            Project,
            {},
          ).pipe(Effect.map(({ id }) => id)),
      };
    };

    const client: SubspaceContract = { as };
    return client;
  });

/** The API of Subspace. */
export class Subspace extends Context.Service<Subspace, SubspaceContract>()(
  "suco/subspace/Subspace",
) {
  /** Without a token, it uses the sign-in of Subspace on this computer. */
  static readonly layer = signInToSubspace.pipe(
    clientWith,
    Layer.effect(Subspace),
  );
  /** It needs a token, and no files or programs. So it also works in a Cloudflare Worker. */
  static readonly layerWithToken = connectWithToken.pipe(
    clientWith,
    Layer.effect(Subspace),
  );
}
