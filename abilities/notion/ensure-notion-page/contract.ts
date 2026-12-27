import { Schema } from "effect";
import { Ability } from "suco";
import {
  addressOf,
  NOTION_CHANGE,
  pageIdOf,
  Text,
  values,
} from "../_notion/contract.ts";

const { Boolean, NonEmptyString, optionalKey, String } = Schema;

export class EnsureNotionPage extends Ability("ensure-notion-page", {
  description:
    "Make sure that Notion has a page with this title directly below another page, such as the notes of a meeting, or as a row of a database, such as a task. If there is one, it changes nothing, also not its text and properties, and `changed` is false. It does not see a page inside of a column, a toggle or another block. The title is only in `title`, and not in `properties`. After `RequestUncertain`, wait some seconds and make the same call again, but not with `another`. Notion sends nobody a message about the new page.",
  effect: "writes",
  input: {
    parent: addressOf("page above it, or of the database", pageIdOf),
    title: NonEmptyString,
    text: optionalKey(Text),
    properties: optionalKey(values),
    another: optionalKey(
      Boolean.annotate({
        description:
          "True to add one more, also if there is one with this title. The same call again adds a second one, so after `RequestUncertain`, look with `query-notion-database` or `read-notion-page` if it is there",
      }),
    ),
  },
  output: { id: String, url: optionalKey(String), changed: Boolean },
  ...NOTION_CHANGE,
}) {}
