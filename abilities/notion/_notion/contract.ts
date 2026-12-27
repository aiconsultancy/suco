import { Schema } from "effect";
import { SecretMissing } from "suco";
import { RequestFailed, RequestUncertain } from "suco/http";
import { NotionMismatch } from "./properties.ts";

/** What each contract needs. */
export const NOTION = {
  errors: [SecretMissing, RequestFailed],
  secrets: {
    NOTION_API_KEY:
      "a token of Notion, from https://app.notion.com/developers/connections",
  },
} as const;
export const NOTION_CHANGE = {
  ...NOTION,
  errors: [...NOTION.errors, RequestUncertain, NotionMismatch],
} as const;

const ID =
  /(?:^|[/-])([\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\/*$/iu;
/** The ID at the end of an address, or the ID alone. */
export const idOf = (address: string) =>
  ID.exec(URL.parse(address)?.pathname ?? address)?.[1] ?? "";
/** The same, but if a page is open at the side of a database, this is the page. */
export const pageIdOf = (address: string) =>
  idOf(URL.parse(address)?.searchParams.get("p") ?? address);

export const addressOf = (what: string, find: (address: string) => string) =>
  Schema.String.annotate({
    description: `The address or the ID of the ${what}`,
  }).check(
    Schema.makeFilter<string>((address) => find(address) !== "", {
      message: `This is no address of a ${what} in Notion, and no ID with 32 characters`,
    }),
  );
export const page = addressOf("page", pageIdOf);
export const unreadable = Schema.Array(Schema.String).annotate({
  description: "The IDs of more results, of which Notion gave only the ID",
});
export const next = Schema.NonEmptyString.annotate({
  description: "The `next` of the last call",
}).pipe(Schema.optionalKey);

/**
 * The first ones stand for something that is there already, and with an end and no address, they make a
 * new page. The next ones tell somebody, and the last ones run code.
 */
const REFUSED =
  /(?<!(?<!\\)\\(?:\\\\)*)<(?:(?:page|database|folder|file|synced[-_]block|custom-block)\b(?:"[^"]*"|'[^']*'|[^"'>])*?\burl\s*=|\/(?:page|database)\b|mention\b|mail\b|meeting-notes\b)|(?:\]\(|\]:|<|=\s*["']?)\s*<?(?:javascript|vbscript|data):/iu;
export const Text = Schema.NonEmptyString.annotate({
  description:
    "Markdown, with an empty line between two paragraphs, and an image on a line of its own. Notion also knows some tags, such as <callout>, but no other HTML. Write \\$ for the sign, because $a$ is a formula",
}).check(
  Schema.makeFilter<string>((text) => !REFUSED.test(text), {
    message:
      "This has a tag that can move, change or make something in Notion, or tell somebody, or a link that runs code. Write a link such as [title](address), or \\< for the sign itself",
  }),
);
export const values = Schema.Record(Schema.String, Schema.Json).annotate({
  description:
    'By their name, in the form that `query-notion-database` gives, such as {"Status":"Done","Tags":["api"],"Estimate":2.5,"Urgent":true,"Note":"Any text","Due":{"start":"2026-12-31","end":null},"Owner":[{"id":"…"}],"Projects":["ID of a page"]}. A time is such as 2026-12-31T09:00:00+01:00. A new list replaces the old one. For no value, give [] for a list, "" for a text or a title, false for a checkbox, and null for all else',
});
