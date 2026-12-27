# Notion

Suco does not have these abilities built in. Add them first:

```sh
suco add notion
```

Six abilities work with what a team has in [Notion](https://www.notion.com). The first three change nothing:

| Ability                 | What it does                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------- |
| `find-notion-pages`     | Finds pages and databases by words of their title, or those that somebody changed last |
| `read-notion-page`      | Reads a page as Markdown, with its properties                                          |
| `query-notion-database` | Reads the rows of a database, such as tasks, and the options of its properties         |
| `ensure-notion-page`    | Adds a page below another one, or a row to a database, if there is none with its title |
| `update-notion-page`    | Changes properties of a row, or the title of a page                                    |
| `add-notion-text`       | Adds text to the end of a page                                                         |

## What they need

1. Make an internal connection in the [developer portal](https://app.notion.com/developers/connections) of Notion. Under
   **Configuration**, it needs the capability to read content. `ensure-notion-page` also needs **Insert content**, and
   the other two that change something need **Update content**. With the one for user information, you also see the names of
   people.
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

## Add a page or a row

```sh
suco run ensure-notion-page --input - <<'JSON'
{
  "parent": "https://www.notion.so/acme/Meetings-1f0a2b3c4d5e6f708192a3b4c5d6e7f8",
  "title": "Weekly 2026-12-28",
  "text": "## Decisions\n\n- We ship on Monday\n\n## Open\n\n- [ ] Ask Ada about the budget"
}
JSON
suco run ensure-notion-page --input - <<'JSON'
{
  "parent": "https://www.notion.so/acme/2f0a2b3c4d5e6f708192a3b4c5d6e7f8",
  "title": "Renew the certificate",
  "properties": { "Status": "To do", "Due": { "start": "2026-12-31" } }
}
JSON
```

- **If there is a page with this title, it adds nothing.** `changed` is then false, and the page has not got your text and
  properties. It looks for exactly this title, directly below the page or in the database. Capital letters matter. What is in
  the trash and a row that is archived do not count.
- **It does not see a page inside of a column, a toggle or another block of the page above**, so it can add a second one.
- To add one more with the same title, use `"another": true`.
- **After `RequestUncertain`, wait some seconds and make the same call again.** Notion cannot say if it did the first one,
  but the second call finds the page if it is there. With `another`, look yourself first.
- The page and its text go to Notion in one request, so Suco never stops in the middle of a text. Notion takes at most 5,000
  blocks and about 500 KB in one page, and says so if it is more. Put the rest in with `add-notion-text`.
- Below a page with more than 1000 blocks, it adds nothing, and the error says so. Only `another` adds one there. The
  same if Notion finds a row that is not shared with the connection, because its title can be another one. Two calls at
  the same moment can both add the page.
- It does not use the template of a database.
- If a page is open at the side of a database, the address in your browser means that page, and not the database.

## Change a row

```sh
suco run update-notion-page --input \
  '{"page":"https://www.notion.so/acme/Renew-3f0a2b3c4d5e6f708192a3b4c5d6e7f8","properties":{"Status":"Done"}}'
```

- It changes only the properties that you name, and gives their values `before` and `after`. If all is so already, it sends
  no change, and `changed` is false.
- The values have the form that `query-notion-database` gives. The title is a property too. Of a page that is no row, it is
  `title`.

  | Type                      | Value                                                                                       |
  | ------------------------- | ------------------------------------------------------------------------------------------- |
  | Title, text               | `"Any text"`, or `""` for none                                                              |
  | Select, status            | `"Done"`, or null. A status then gets the default option of the database                    |
  | Multi-select              | `["api","web"]`, or `[]`                                                                    |
  | Number, URL, email, phone | `2.5` or `"https://example.com"`, or null                                                   |
  | Checkbox                  | true or false                                                                               |
  | Date                      | `{"start":"2026-12-31"}`, or null. For a time, give the offset: `2026-12-31T09:00:00+01:00` |
  | Date with an end          | `{"start":"2026-12-30","end":"2027-01-02"}`                                                 |
  | Person                    | `[{"id":"…"}]`, or `[]`                                                                     |
  | Relation                  | `["ID of a page"]`, or `[]`                                                                 |

- **It replaces what somebody else changed since you read the row.** Only `before` shows this: these are the values that were
  there just before the change. Notion has no way to change a row only if it is still the same.
- After `RequestUncertain`, you can make the same call again.
- **`NotionMismatch` comes before anything changes**, also if only one of the values does not fit. It has the properties of the
  database with their options.
- **It makes no new option.** Notion itself would add one to a select for all who use the database, also after a typing mistake.
  Add it in Notion first.
- **A list replaces the old one**, such as the tags or the owners. So read the row first, and give all that must stay. If there
  can be more than 25 people or related pages, Notion does not show all, so Suco refuses to change them.
- A text property loses its links and its format. `before` has only the words. The old version is in the history of the page in
  Notion for some time.
- It cannot change files, places, a verification, and what Notion works out itself, such as a formula.

## Add text

```sh
suco run add-notion-text --input \
  '{"page":"https://www.notion.so/acme/Log-4f0a2b3c4d5e6f708192a3b4c5d6e7f8","text":"## 2026-12-28\n\nThe backup works again."}'
```

- **Each call adds the text one more time.** After `RequestUncertain`, read the end of the page before you try again.
- The text goes to Notion in one request, so Suco never stops in the middle of it.
- `warnings` says what Notion changed in it. `ensure-notion-page` cannot say this, because Notion does not tell it there. So read
  the page if it has more than simple Markdown.

## What a text can have

- It is the [Markdown of Notion](https://developers.notion.com/guides/data-apis/notion-flavored-markdown). Put an empty line
  between two paragraphs, because Notion joins lines that follow each other. An image needs a line of its own.
- Notion does not know other HTML, such as `<div>`. It takes these tags away, or shows them as text.
- `$a$` is a formula. Write `\$` if you mean money, and `\<` for the sign.
- **Suco refuses some tags.** `<page url="…">` and others with the address of something that is there already can move
  or change it, for example if your agent copies the text of another page. `<page>Title</page>` can make a new page. A
  `<mention>` tells somebody, or starts an agent of Notion. Write a link instead.
- It also refuses links that run code, such as `javascript:`.
- A title and a text property are never Markdown. Notion shows them as they are.

**Who gets a message:** Notion tells nobody about a new page or a change of a row, also not a person who becomes the owner. An
automation of the database still runs, and can send one. For text at the end of a page, Notion has no such switch, so it can
tell those who follow the page.

## Limits

Of some pages in a list, Notion gives only the ID. These IDs are in `unreadable`, and not in `pages` or `rows`.

Notion takes about three requests in a second. If there were too many, Suco waits up to 10 seconds and tries again. If it
would be longer, the error says how long.

Suco sends your token to `https://api.notion.com`. To use another address, for example an emulator, set `NOTION_API_URL`.
