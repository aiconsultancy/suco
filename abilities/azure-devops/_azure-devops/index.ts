// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, Option, Redacted, Ref, Schema, Struct } from "effect";
import { Base64 } from "effect/encoding";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ifSet, SecretMissing } from "suco";
import { makeRun } from "suco/commands";
import { hideSecrets } from "suco/hide";
import {
  makeRead,
  makeWrite,
  RequestFailed,
  RequestUncertain,
} from "suco/http";

/** What each contract needs. */
export const AZURE_DEVOPS = {
  errors: [SecretMissing, RequestFailed],
  secrets: {
    AZURE_DEVOPS_TOKEN:
      "a personal access token for one organization of Azure DevOps. Without it, Suco uses the sign-in of `az`, but only for https://dev.azure.com",
  },
} as const;

/** The rest of a name cannot leave its place in the address. */
export const Project = Schema.String.check(
  Schema.isPattern(/^[^._]/u),
).annotate({ description: "Its name or its ID" });

/** The API leaves out a value that is not there, or gives null. */
export const maybe = <S extends Schema.Top>(schema: S) =>
  schema.pipe(Schema.NullOr, Schema.optionalKey);

/** All that is for the cloud, and Azure DevOps Server since 2020, have this version. */
const VERSION = "6.0";
const CLOUD = "https://dev.azure.com/";
/** The organization, or somewhere on a server of one's own. Only such a server can have no `https`. */
const ADDRESS =
  /^https:\/\/dev\.azure\.com\/[^/]+$|^https?:\/\/(?!dev\.azure\.com\/)[^/@]+\/./u;
/** The ID of Azure DevOps at Microsoft. It is public, and the same for all. */
const SERVICE = "499b84ac-1321-427f-aa17-267ca6975798";
/** The token works for about an hour. */
const TOKEN_OF_AZ = `account get-access-token --resource=${SERVICE} --query=accessToken --output=tsv`;
/** With a wrong token, Azure DevOps gives the page for the sign-in with 203, or sends us there with 302. */
const NOT_SIGNED_IN: ReadonlyArray<number | undefined> = [203, 302, 401];
const NO_SIGN_IN =
  "The sign-in did not work. The token can be wrong, too old, for another organization, or without the right for this. ";

/** Make a function that signs in, and gives the calls of the API. */
export const makeAzureDevops = Effect.gen(function* () {
  const address = yield* Config.String("AZURE_DEVOPS_URL").pipe(
    Config.withDefault(""),
  );
  const base = address.replace(/\/+$/u, "");
  const refuse = (reason: string) => RequestFailed.make({ host: base, reason });
  const http = yield* HttpClient.HttpClient;
  const write = yield* makeWrite;
  const run = yield* makeRun;
  const signInWithAz = run("az", ...TOKEN_OF_AZ.split(" ")).pipe(
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () => refuse("az gave no answer in 30 seconds"),
    }),
    Effect.mapError(({ reason }) =>
      refuse(
        `Set AZURE_DEVOPS_TOKEN, or sign in with \`az login\`: ${hideSecrets(reason).slice(0, 2000)}`,
      ),
    ),
    Effect.map((stdout) => Redacted.make(stdout.trim())),
  );

  return Effect.fnUntraced(function* (
    secret: Effect.Effect<Redacted.Redacted, SecretMissing>,
  ) {
    if (!ADDRESS.test(base)) {
      return yield* refuse(
        "Set AZURE_DEVOPS_URL to the address with your organization, such as https://dev.azure.com/example, or with the collection of your server",
      );
    }
    // The token of `az` is for the cloud, so no other server gets it.
    const isPersonal =
      !base.startsWith(CLOUD) || Option.isSome(yield* ifSet(secret));
    const token = yield* isPersonal ? secret : signInWithAz;
    const plain = Redacted.value(token);
    /** Suco itself hides only a whole secret that a contract declares. */
    const hidden = [
      Base64.encode(`:${plain}`).replace(/=+$/u, ""),
      plain,
    ].filter((one) => one.length >= 8);
    const hide = (text: string) =>
      hidden.reduce((all, one) => all.replaceAll(one, "<redacted>"), text);

    // A list can have less than `$top` though there is more, so only this header tells it.
    const next = yield* Ref.make("");
    const read = yield* Effect.provideService(
      makeRead,
      HttpClient.HttpClient,
      HttpClient.tap(http, ({ headers }) =>
        Ref.set(next, headers["x-ms-continuationtoken"] ?? ""),
      ),
    );
    const complete = (request: HttpClientRequest.HttpClientRequest) =>
      request.pipe(
        HttpClientRequest.prependUrl(base),
        isPersonal
          ? HttpClientRequest.basicAuth("", token)
          : HttpClientRequest.bearerToken(token),
        HttpClientRequest.acceptJson,
      );
    const explain = (why: RequestFailed) =>
      RequestFailed.make(
        Struct.evolve(why, {
          reason: (reason) =>
            `${NOT_SIGNED_IN.includes(why.status) ? NO_SIGN_IN : ""}${hide(reason)}`,
        }),
      );
    /** With a body, it is a POST that also changes nothing. */
    const ask = <A>(
      path: string,
      reply: Schema.Codec<A, unknown>,
      params: Readonly<Record<string, string | number>> = {},
      body?: Schema.JsonObject,
    ) => {
      const options = { urlParams: { "api-version": VERSION, ...params } };
      const request = body
        ? HttpClientRequest.post(path, options).pipe(
            HttpClientRequest.bodyJsonUnsafe(body),
          )
        : HttpClientRequest.get(path, options);
      return read(complete(request), Schema.fromJsonString(reply)).pipe(
        Effect.mapError(explain),
      );
    };
    /** Send a JSON Patch. Azure DevOps does all of it, or nothing. */
    const change = <A>(
      method: "PATCH" | "POST",
      path: string,
      patch: ReadonlyArray<Schema.JsonObject>,
      reply: Schema.Codec<A, unknown>,
    ) =>
      write(
        HttpClientRequest.make(method)(path, {
          urlParams: { "api-version": VERSION },
        }).pipe(
          HttpClientRequest.bodyJsonUnsafe(patch, {
            contentType: "application/json-patch+json",
          }),
          complete,
        ),
        Schema.fromJsonString(reply),
      ).pipe(
        Effect.mapError((why) => {
          if (why._tag === "RequestFailed") {
            return explain(why);
          }
          // With the page for the sign-in in place of an answer, nothing has changed.
          return NOT_SIGNED_IN.includes(why.status)
            ? refuse(`${NO_SIGN_IN}HTTP ${why.status}`)
            : RequestUncertain.make(Struct.evolve(why, { reason: hide }));
        }),
      );
    /** If the last answer was a list that has more. */
    const hasMore = Effect.map(Ref.get(next), Boolean);
    return { base, ask, change, hide, hasMore };
  });
});
export type Connection = Effect.Success<
  ReturnType<Effect.Success<typeof makeAzureDevops>>
>;
