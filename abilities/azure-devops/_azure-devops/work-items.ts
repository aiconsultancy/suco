import { Effect, Schema } from "effect";
import { type Connection, maybe } from "./index.ts";

const { Array, Int, NullOr, String, Struct } = Schema;

/** An older server gives a text, such as `Ada Lovelace <ada@example.com>` or `Ada Lovelace <EXAMPLE\ada>`. */
export const Person = Schema.Union([Struct({ displayName: String }), String]);
/** Without the email address. */
export const nameOf = (person: typeof Person.Type) =>
  typeof person === "string"
    ? person.replace(/^([^<>\n]+) <[^<>\s]*[@\\][^<>\s]*>$/u, "$1")
    : person.displayName;
export const WorkItem = Struct({
  id: Int,
  type: String,
  title: String,
  state: String,
  assignee: NullOr(String),
  project: String,
  url: String,
});
/** What a `WorkItem` has in the answer of Azure DevOps. Each process has these. */
export const Fields = Struct({
  "System.WorkItemType": String,
  "System.Title": String,
  "System.State": String,
  "System.AssignedTo": maybe(Person),
  "System.TeamProject": String,
});
/** Each change makes a new `rev`. */
export const Item = Struct({ id: Int, rev: Int, fields: Fields });

/** Nothing has changed. */
export class AzureDevopsConflict extends Schema.TaggedError<AzureDevopsConflict>()(
  "AzureDevopsConflict",
  { reason: String },
) {}

/** The same text for people. HTML in it stays a text, so only Markdown makes a tag. */
export const htmlOf = (markdown: string) =>
  Bun.markdown
    // Two spaces at its end keep a line. The option of Bun for this does nothing in HTML.
    .html(markdown.replaceAll(/\r?\n/gu, "  \n"), {
      autolinks: { url: true },
      noHtmlBlocks: true,
      noHtmlSpans: true,
      tasklists: false,
    })
    // Only code still has them now, and after a `\` they would break a command.
    .replaceAll("  \n", "\n");
/** Nothing to see, a picture, a link to nowhere or to a script, and how the API names a person to send a mail. */
const REFUSED =
  /^$|<img |<a href="(?!https?:|mailto:)|@&lt;[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}&gt;/iu;
export const Markdown = Schema.String.annotate({
  description:
    "Markdown, without pictures and mentions. HTML in it stays a text. A link needs its whole address",
}).check(
  Schema.makeFilter(
    (text) =>
      !REFUSED.test(htmlOf(text)) ||
      "Suco sends no empty text, no picture, no mention, and no link without https:, http: or mailto:",
  ),
);

/** A JSON Patch that sets each value that is there. */
export const patchOf = (
  values: Readonly<Record<string, Schema.Json | undefined>>,
) =>
  Object.entries(values).flatMap(([path, value]) =>
    value === undefined ? [] : [{ op: "add", path, value }],
  );

export const isSame = (one: string, other: string) =>
  one.trim().toLowerCase() === other.trim().toLowerCase();

const States = Struct({
  value: Array(Struct({ name: String, category: String })),
});
/** The states that a type can have. It is an error if there is no such type. */
export const statesOf = ({ ask }: Connection, project: string, type: string) =>
  ask(
    `/${encodeURIComponent(project)}/_apis/wit/workitemtypes/${encodeURIComponent(type)}/states`,
    States,
    // There is no version of it without `preview`.
    { "api-version": "6.0-preview.1" },
  ).pipe(Effect.map(({ value }) => value));

export const itemOf = (
  base: string,
  id: number,
  fields: typeof Fields.Type,
) => ({
  id,
  type: fields["System.WorkItemType"],
  title: fields["System.Title"],
  state: fields["System.State"],
  assignee: nameOf(fields["System.AssignedTo"] ?? "") || null,
  project: fields["System.TeamProject"],
  // Azure DevOps finds the project itself.
  url: `${base}/_workitems/edit/${id}`,
});
