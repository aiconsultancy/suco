import { Effect, Schema } from "effect";
import { makeConfluence } from "../_atlassian/index.ts";
import { LONGEST, ReadConfluencePage } from "./contract.ts";

const { String, Struct } = Schema;
const Page = Struct({
  title: String,
  status: String,
  version: Struct({ number: Schema.Int }),
  body: Struct({ storage: Struct({ value: String }) }),
  _links: Struct({ webui: String }),
});

export const ReadConfluencePageImplementation = ReadConfluencePage.implement(
  Effect.map(makeConfluence, (connect) =>
    Effect.fn(function* ({ id, from = 0 }, { secrets }) {
      const { site, get } = yield* connect(secrets.ATLASSIAN_API_TOKEN);
      const { title, status, version, body, _links } = yield* get(
        `/wiki/api/v2/pages/${id}`,
        Page,
        { "body-format": "storage" },
      );
      const text = body.storage.value;
      // An emoji has two units, and a cut between them would break it.
      const cut = text
        .slice(from, from + LONGEST)
        .replace(/[\uD800-\uDBFF]$/u, "");
      const end = from + cut.length;
      return {
        title,
        status,
        version: version.number,
        url: `${site}/wiki${_links.webui}`,
        text: cut,
        next: end < text.length ? end : null,
      };
    }),
  ),
);
