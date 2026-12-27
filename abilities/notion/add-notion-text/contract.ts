import { Schema } from "effect";
import { Ability } from "suco";
import { NOTION_CHANGE, page, Text } from "../_notion/contract.ts";

export class AddNotionText extends Ability("add-notion-text", {
  description:
    "Add text to the end of a page in Notion, also of one that is the row of a database. What is there stays as it is. Each call adds the text one more time, so after `RequestUncertain`, look with `read-notion-page` if it is there. Notion can send a message to those who follow the page.",
  effect: "writes",
  input: { page, text: Text },
  output: {
    warnings: Schema.Array(Schema.String).annotate({
      description: "What Notion changed in the text, or did not understand",
    }),
  },
  ...NOTION_CHANGE,
}) {}
