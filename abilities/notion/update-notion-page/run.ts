import { Effect, Equal, Option, Struct } from "effect";
import { pageIdOf } from "../_notion/contract.ts";
import {
  NO_ROW,
  NotionMismatch,
  Page,
  show,
  takenBy,
} from "../_notion/properties.ts";
import { DataSource, makeNotion, notifications } from "../_notion/service.ts";
import { UpdateNotionPage } from "./contract.ts";

export const UpdateNotionPageImplementation = UpdateNotionPage.implement(
  Effect.map(makeNotion, (connect) =>
    // greybeard: this can replace what somebody changes at the same moment, because Notion has no conditional change.
    Effect.fn(function* ({ page, properties }, { secrets }) {
      const { get, change } = connect(yield* secrets.NOTION_API_KEY);
      const path = `/pages/${pageIdOf(page)}`;
      const old = yield* get(path, Page);
      const source = old.parent.data_source_id;
      const { properties: definitions } = source
        ? yield* get(`/data_sources/${source}`, DataSource)
        : { properties: NO_ROW };
      const wanted = yield* takenBy(definitions, properties);
      const only = (one: typeof Page.Type) => {
        const asked = Struct.pick(one.properties, Object.keys(wanted));
        return show({ ...one, properties: asked });
      };

      const before = only(old);
      if (before.incomplete.length > 0) {
        return yield* NotionMismatch.make({
          reason: `Notion gives only a part of ${before.incomplete.join(", ")}, so a new value could remove what nobody sees here. Change it in Notion`,
        });
      }
      const now = yield* Effect.option(takenBy(definitions, before.properties));
      const body = { properties: wanted, notifications };
      const after = Equal.equals(now, Option.some(wanted))
        ? before
        : only(yield* change("PATCH", path, body, Page));
      return {
        changed: !Equal.equals(before.properties, after.properties),
        before: before.properties,
        after,
      };
    }),
  ),
);
