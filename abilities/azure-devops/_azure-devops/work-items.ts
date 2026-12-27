import { Schema } from "effect";
import { maybe } from "./index.ts";

const { Int, NullOr, String, Struct } = Schema;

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
