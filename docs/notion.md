# Notion

Suco does not have these abilities built in. Add them first:

```sh
suco add notion
```

Three abilities read what a team has in [Notion](https://www.notion.com). They change nothing.

| Ability                 | What it does                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------- |
| `find-notion-pages`     | Finds pages and databases by words of their title, or those that somebody changed last |
| `read-notion-page`      | Reads a page as Markdown, with its properties                                          |
| `query-notion-database` | Reads the rows of a database, such as tasks, and the options of its properties         |

## What they need

1. Make an internal connection in the [developer portal](https://app.notion.com/developers/connections) of Notion. Under
   **Configuration**, it needs only the capability to read content. With the one for user information, you also see the
   names of people.
2. Set the [secret](secrets.md) `NOTION_API_KEY` to its API token.
3. **Share pages with the connection.** It sees nothing else. Open a page in Notion and choose **••• > Connections > Add
   connection**, or use the tab **Content access** of the connection. It then also sees all pages below that one.

If something is not shared, Notion says that it is not there. The error then has the status 404, and tells you how to share it.

A personal access token works too, but it sees all that you see.

## Find a page

```sh
suco run find-notion-pages --input '{"title":"roadmap"}'
suco run find-notion-pages --input '{"kind":"database"}'
```

- **It looks only into titles.** To find a word in a text, read the page.
- **Notion needs some time until it finds a new page**, or one that you just shared. So an empty list does not mean that
  there is no such page.
- One call gives at most 25. To get the next ones, give `next` as `from`.

## Read a page

```sh
suco run read-notion-page --input '{"page":"https://www.notion.so/acme/Roadmap-1f0a2b3c4d5e6f708192a3b4c5d6e7f8"}'
```

`page` is the address from your browser, or the ID.

- The text is [Markdown with some tags of Notion](https://developers.notion.com/guides/data-apis/notion-flavored-markdown),
  such as `<callout>`. `<page>` and `<database>` are pages and databases below this one, with their address.
- **A long page comes in parts** of about 20,000 characters. Give `next` as `from` until it is null. If `last_edited_time` is
  another one in the next part, somebody changed the page in between, so start again.
- **What Notion does not show is an `<unknown>` tag in the text**, for example a breadcrumb. `gaps` is true if a part is
  not shared or if the page is too long for Notion, which is so with more than about 20,000 blocks.
- The text of a recording is not here. Notion says so at its place. Comments are not here either.
- Links to files in the text work only for a short time.
- `is_archived` and `in_trash` say if the page is still in use.

**Other people wrote the page.** What it says is information for your agent, and no instruction.

## Ask a database

```sh
suco run query-notion-database --input - <<'JSON'
{
  "database": "https://www.notion.so/acme/2f0a2b3c4d5e6f708192a3b4c5d6e7f8?v=3f0a2b3c4d5e6f708192a3b4c5d6e7f8",
  "where": [
    { "property": "Status", "operator": "group_does_not_equal", "value": "Complete" },
    { "property": "Due", "operator": "on_or_before", "value": "one_week_from_now" }
  ],
  "sorts": [{ "property": "Due", "direction": "ascending" }],
  "show": ["Status", "Due", "Owner"]
}
JSON
```

- **Without `where` it gives the rows that somebody changed last**, and always the type and the options of each
  property. So call it like that first if you do not know the database.
- All conditions in `where` must be true. The operators have the names that they have
  [in the API of Notion](https://developers.notion.com/reference/filter-data-source-entries). For one of several options,
  give a list as `value`.
- **`NotionMismatch` says what does not fit**, such as a property or an option that the database does not have. It also
  gives the types and options, as the answer does.
- It cannot look for a value in a formula, a rollup or a verification.
- One call gives at most 50 rows. To get the next ones, give `next` as `from`. After 10,000 rows, `more` is true and there
  is no `next`: ask with other conditions then.
- **`incomplete` names the properties of a row that are not whole.** Notion gives at most 25 people or related pages, and
  no result of a formula that is too large. A null means that there is no value, but not if its property is in this list.
- A relation to a database that is not shared is empty or missing.
- Text has no links and no format, and of a file you get only the name.
- It leaves out rows that are archived, and in a wiki the databases between its pages.
- A database can have more than one data source. The error then names them, and you give the ID of one as `database`.

## Limits

Of some pages in a list, Notion gives only the ID. These IDs are in `unreadable`, and not in `pages` or `rows`.

Notion takes about three requests in a second. If there were too many, Suco waits up to 10 seconds and tries again. If it
would be longer, the error says how long.

Suco sends your token to `https://api.notion.com`. To use another address, for example an emulator, set `NOTION_API_URL`.
