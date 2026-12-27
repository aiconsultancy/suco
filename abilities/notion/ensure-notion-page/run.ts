import { Effect, Option, Schema, Stream } from "effect";
import { pageIdOf } from "../_notion/contract.ts";
import {
  NO_ROW,
  NotionMismatch,
  Page,
  takenBy,
  titleOf,
  titlesIn,
} from "../_notion/properties.ts";
import { isOther, makeNotion, notifications } from "../_notion/service.ts";
import { EnsureNotionPage } from "./contract.ts";

const { NullOr, optionalKey, String, Struct } = Schema;
/** In blocks. To look at more would take too long. */
const MOST = 1000;
const Below = Struct({
  results: Schema.Array(
    Struct({
      id: String,
      in_trash: Schema.Boolean,
      child_page: optionalKey(Struct({ title: String })),
    }),
  ),
  next_cursor: NullOr(String),
});
/** Without the address, if the connection can add pages but not read them. */
const Added = Struct({ id: String, url: optionalKey(String) });

/** What Suco saw below the page, or in the database. */
interface Seen {
  readonly pages: ReadonlyArray<{
    readonly id: string;
    readonly title?: string | undefined;
  }>;
  readonly more: boolean;
  /** The first row of which Notion gave only the ID. */
  readonly hidden?: string | undefined;
}
/** Why nobody knows if there is a page with the title, or which one it is. */
const unsure = ({ more, hidden }: Seen, [one, other]: Seen["pages"]) => {
  if (one && other) {
    return `There is more than one page with this title, such as ${one.id} and ${other.id}`;
  }
  if (more) {
    return `The page above has more than ${MOST} blocks, or the database too many rows with almost this title, so Suco did not see all of them`;
  }
  return one || hidden === undefined
    ? undefined
    : `The database has a row that is not shared with the connection, and its title can be this one: ${hidden}`;
};

export const EnsureNotionPageImplementation = EnsureNotionPage.implement(
  Effect.map(makeNotion, (connect) =>
    // greybeard: two calls at the same moment can both add the page, because Notion has no conditional create.
    Effect.fn(function* (input, { secrets }) {
      const notion = connect(yield* secrets.NOTION_API_KEY);
      const { title, text: markdown, another = false } = input;
      const page_id = pageIdOf(input.parent);
      const source = yield* notion
        .source(page_id)
        .pipe(Effect.catchIf(isOther, () => Effect.succeed(null)));
      const definitions = source?.properties ?? NO_ROW;
      const [name = "title"] = titlesIn(definitions);
      const { [name]: twice = title, ...others } = input.properties ?? {};
      if (twice !== title) {
        return yield* NotionMismatch.make({
          reason: `"${name}" is the title. Give it only in \`title\``,
        });
      }
      const values = { ...others, [name]: title };
      const properties = yield* takenBy(definitions, values);

      const rows = Effect.fnUntraced(function* (id: string) {
        const filter = { property: name, title: { equals: title } };
        // In a wiki, there can also be databases between the rows.
        const body = { filter, result_type: "page" };
        const path = `/data_sources/${id}/query`;
        const asked = notion.list(path, body, Page, [name]);
        const { results, unreadable, more } = yield* asked;
        const pages = results.map((row) => ({
          ...row,
          title: titleOf(row.properties),
        }));
        return { pages, more, hidden: unreadable[0] };
      });
      const below = Stream.paginate("", (from) =>
        Effect.map(
          notion.get(`/blocks/${page_id}/children?page_size=100${from}`, Below),
          ({ results, next_cursor: next }) => [
            results.map(({ id, in_trash, child_page }) => ({
              id,
              title: in_trash ? undefined : child_page?.title,
            })),
            next === null
              ? Option.none()
              : Option.some(`&start_cursor=${encodeURIComponent(next)}`),
          ],
        ),
      ).pipe(
        Stream.take(MOST + 1),
        Stream.runCollect,
        Effect.map((pages) => ({ pages, more: pages.length > MOST })),
      );

      const seen: Seen = another
        ? { pages: [], more: false }
        : yield* source ? rows(source.id) : below;
      const same = seen.pages.filter((one) => one.title === title);
      const reason = unsure(seen, same);
      if (reason !== undefined) {
        return yield* NotionMismatch.make({
          reason: `${reason}. To add one more, use \`another\``,
        });
      }
      const [found] = same;
      if (found !== undefined) {
        const there = yield* notion
          .get(`/pages/${found.id}`, Added)
          .pipe(
            Effect.catchIf(isOther, () => Effect.succeed({ id: found.id })),
          );
        return { ...there, changed: false };
      }
      const parent = source ? { data_source_id: source.id } : { page_id };
      const body = { parent, properties, markdown, notifications };
      const added = yield* notion.change("POST", "/pages", body, Added);
      return { ...added, changed: true };
    }),
  ),
);
