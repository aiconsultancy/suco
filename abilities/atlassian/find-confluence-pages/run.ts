import { Effect, Schema } from "effect";
import { makeConfluence } from "../_atlassian/index.ts";
import { FindConfluencePages } from "./contract.ts";

const { optionalKey, String, Struct } = Schema;
const Found = Struct({
  results: Schema.Array(
    Struct({
      content: optionalKey(Struct({ id: String, type: String })),
      entityType: String,
      title: String,
      excerpt: String,
      url: String,
    }),
  ),
  _links: optionalKey(Struct({ next: optionalKey(String) })),
});

export const FindConfluencePagesImplementation = FindConfluencePages.implement(
  Effect.map(makeConfluence, (connect) =>
    Effect.fn(function* ({ cql, limit = 25 }, { secrets }) {
      const { site, get } = yield* connect(secrets.ATLASSIAN_API_TOKEN);
      const { results, _links } = yield* get("/wiki/rest/api/search", Found, {
        cql,
        limit: limit + 1,
        // Without it, there are marks around the words of the query.
        excerpt: "indexed_unescaped",
      });
      return {
        results: results
          .slice(0, limit)
          .map(({ content, entityType, title, excerpt, url }) => ({
            id: content?.id ?? null,
            type: content?.type ?? entityType,
            title,
            excerpt,
            url: `${site}/wiki${url}`,
          })),
        // Confluence can give less than somebody asked for.
        more: results.length > limit || _links?.next !== undefined,
      };
    }),
  ),
);
