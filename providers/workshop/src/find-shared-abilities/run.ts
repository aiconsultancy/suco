// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Effect, Option, Schema, Stream } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpIncomingMessage,
} from "effect/http";
import { INDEX_FILE, SharedIndex, TOPIC } from "suco/sharing";
import { FindSharedAbilities, SearchFailed } from "./contract.ts";

const TIMEOUT = "10 seconds";
const CONCURRENCY = 10;

/** More would only fill the context of the agent. */
const LIMIT = 50;
/** In bytes. An index of 500 abilities is smaller. */
const LARGEST_INDEX = 500_000;

/** The most popular repositories, as many as GitHub gives in one answer. */
const SEARCH = `https://api.github.com/search/repositories?q=topic:${TOPIC}&sort=stars&per_page=100`;

/** A command contains these names, so they have no other characters. */
const FullName = Schema.String.check(
  Schema.isPattern(/^[a-z\d]+(?:-[a-z\d]+)*\/[\w.-]+$/iu),
);
const Repositories = Schema.Struct({
  items: Schema.Array(Schema.Struct({ full_name: Schema.String })),
});
const isFullName = Schema.is(FullName);

/** GitHub sends the index as plain text. */
const Index = Schema.fromJsonString(SharedIndex);

export const FindSharedAbilitiesImplementation = FindSharedAbilities.implement(
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;

    return Effect.fn(function* ({ query }, { secrets }) {
      const token = yield* Effect.option(secrets.GITHUB_TOKEN);
      const http = client.pipe(
        HttpClient.mapRequest((request) =>
          Option.match(token, {
            onNone: () => request,
            onSome: (value) => HttpClientRequest.bearerToken(request, value),
          }),
        ),
      );
      const failed = (reason: string) => SearchFailed.make({ reason });

      const search = Effect.gen(function* () {
        const response = yield* http.get(SEARCH);
        if (response.status !== 200) {
          return yield* failed(
            `GitHub answered with HTTP ${String(response.status)}. ${
              Option.isSome(token)
                ? "GITHUB_TOKEN can be wrong, or it was used too often"
                : "Try again in a minute, or set GITHUB_TOKEN"
            }`,
          );
        }
        return yield* HttpIncomingMessage.schemaBodyJson(Repositories)(
          response,
        );
      }).pipe(
        Effect.timeout(TIMEOUT),
        Effect.catchTag(
          ["HttpClientError", "SchemaError", "TimeoutError"],
          ({ message }) => failed(message),
        ),
      );

      const readIndex = Effect.fnUntraced(function* (repository: string) {
        const response = yield* HttpClient.filterStatusOk(http).get(
          `https://raw.githubusercontent.com/${repository}/HEAD/${INDEX_FILE}`,
        );
        let size = 0;
        const text = yield* response.stream.pipe(
          // This cuts off a larger index, which is then not JSON.
          Stream.takeWhile((bytes) => {
            size += bytes.length;
            return size <= LARGEST_INDEX;
          }),
          Stream.decodeText(),
          Stream.mkString,
        );
        const { abilities } = yield* Schema.decodeEffect(Index)(text);
        const owner = repository.replace(/\/.*$/u, "").toLowerCase();
        return abilities.map((ability) => ({
          ...ability,
          name: `${owner}/${ability.name}`,
          repository: `https://github.com/${repository}`,
          add: `suco add ${repository} ${ability.name}`,
        }));
      }, Effect.timeout(TIMEOUT));

      const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
      const { items } = yield* search;
      const [found, unreadable] = yield* Effect.partition(
        items.map(({ full_name: repository }) => repository),
        (repository) =>
          isFullName(repository)
            ? readIndex(repository).pipe(Effect.mapError(() => repository))
            : Effect.fail(repository),
        { concurrency: CONCURRENCY },
      );
      const matching = found.flat().filter(({ name, description }) => {
        const text = `${name} ${description}`.toLowerCase();
        return words.every((word) => text.includes(word));
      });
      return {
        abilities: matching.slice(0, LIMIT),
        more: Math.max(0, matching.length - LIMIT),
        unreadable,
      };
    });
  }),
);
