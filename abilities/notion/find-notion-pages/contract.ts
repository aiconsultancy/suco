import { Schema } from "effect";
import { Ability } from "suco";
import { next, NOTION, unreadable } from "../_notion/contract.ts";
import { About } from "../_notion/properties.ts";

const { NullOr, optionalKey, String } = Schema;
const kind = Schema.Literals(["page", "database"]);

export class FindNotionPages extends Ability("find-notion-pages", {
  description:
    "Find pages and databases in Notion by words of their title, or without `title` those that somebody changed last. It does not look into their text. It finds only what is shared with the connection, and a new page only after some time, so one that is not here can still be there. For the rows of a database, use `query-notion-database`.",
  effect: "reads",
  input: {
    title: optionalKey(Schema.NonEmptyString),
    kind: optionalKey(kind),
    from: next,
  },
  output: {
    pages: Schema.Array(Schema.Struct({ kind, title: String, ...About })),
    unreadable,
    more: Schema.Boolean,
    next: NullOr(String),
  },
  ...NOTION,
}) {}
