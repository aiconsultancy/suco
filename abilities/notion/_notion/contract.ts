import { Schema } from "effect";
import { SecretMissing } from "suco";
import { RequestFailed } from "suco/http";

/** What each contract needs. */
export const NOTION = {
  errors: [SecretMissing, RequestFailed],
  secrets: {
    NOTION_API_KEY:
      "a token of Notion, from https://app.notion.com/developers/connections",
  },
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
export const unreadable = Schema.Array(Schema.String).annotate({
  description: "The IDs of more results, of which Notion gave only the ID",
});
export const next = Schema.NonEmptyString.annotate({
  description: "The `next` of the last call",
}).pipe(Schema.optionalKey);
