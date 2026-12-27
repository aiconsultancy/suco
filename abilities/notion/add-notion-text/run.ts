import { Effect, Schema } from "effect";
import { pageIdOf } from "../_notion/contract.ts";
import { makeNotion } from "../_notion/service.ts";
import { AddNotionText } from "./contract.ts";

const { Array, optionalKey, String, Struct } = Schema;
const Changed = Struct({
  warnings: optionalKey(Array(Struct({ message: String }))),
});

export const AddNotionTextImplementation = AddNotionText.implement(
  Effect.map(makeNotion, (connect) =>
    Effect.fn(function* ({ page, text: content }, { secrets }) {
      const { change } = connect(yield* secrets.NOTION_API_KEY);
      const path = `/pages/${pageIdOf(page)}/markdown`;
      const insert_content = { content, position: { type: "end" } };
      const body = { type: "insert_content", insert_content };
      const { warnings = [] } = yield* change("PATCH", path, body, Changed);
      return { warnings: warnings.map(({ message }) => message) };
    }),
  ),
);
