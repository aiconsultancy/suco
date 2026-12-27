import { Schema } from "effect";
import { Ability } from "suco";
import { NOTION_CHANGE, page, values } from "../_notion/contract.ts";
import { Shown } from "../_notion/properties.ts";

export class UpdateNotionPage extends Ability("update-notion-page", {
  description:
    "Change some properties of a row in a Notion database, such as the status of a task, or the title of a page, which is its property `title`. All else stays as it is. Gives the values before and after: if somebody changed one since you read it, this replaces it, and only `before` shows it. Notion sends nobody a message about it, but an automation of the database can.",
  effect: "writes",
  input: { page, properties: values },
  output: {
    changed: Schema.Boolean.annotate({
      description:
        "If the values are other ones now. Look at `after` too, because Notion can take a value in another form",
    }),
    before: Shown.properties,
    after: Schema.Struct(Shown),
  },
  ...NOTION_CHANGE,
}) {}
