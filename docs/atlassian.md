# Atlassian

Suco does not have these abilities built in. Add them first:

```sh
suco add atlassian
```

Six abilities work with [Jira Cloud](https://www.atlassian.com/software/jira) and Confluence Cloud:

| Ability                 | What it does                                                      |
| ----------------------- | ----------------------------------------------------------------- |
| `find-jira-issues`      | Finds issues with a JQL query                                     |
| `read-jira-issue`       | Reads an issue with its description, links and newest comments    |
| `ensure-jira-issue`     | Finds the open issue with a summary, or creates it if none exists |
| `update-jira-issue`     | Moves an issue to another status, adds a comment, or both         |
| `find-confluence-pages` | Finds pages with a CQL query                                      |
| `read-confluence-page`  | Reads a page                                                      |

## What they need

Create an API token at `id.atlassian.com`, under **Security**. Then set:

- `ATLASSIAN_URL` to the address of your site, such as `https://example.atlassian.net`. Only you can set it, and not an agent,
  because the token goes there.
- `ATLASSIAN_EMAIL` to the email address of the account that has the token.
- The [secret](secrets.md) `ATLASSIAN_API_TOKEN` to the token. Each token stops working after at most a year.

**For a token with scopes, also set `ATLASSIAN_CLOUD_ID`.** It works only at another address of Atlassian. You see the id at
`https://example.atlassian.net/_edge/tenant_info`. The token needs the scopes `read:jira-user`, `read:jira-work` and, to change
something, `write:jira-work`. For Confluence, it needs `read:confluence-user`, `search:confluence` and `read:page:confluence`. Such
a token is only for one of the two. A service account can have no other.

Each call looks first if the token is right. With a wrong one, Jira answers a search with an empty list and not with an error.

## Find and read issues

```sh
suco run find-jira-issues --input '{"jql":"project = ENG AND statusCategory != Done AND assignee = currentUser()"}'
suco run read-jira-issue --input '{"key":"ENG-42"}'
```

- **You get only what the user of the token can see.** If somebody hides a project or an issue from this user, Jira does not say
  so in a list. For one issue, Jira says that it does not exist or that you have no permission.
- You get at most 25 issues, or `limit`, and `more` is true if there are more.
- **The texts are in the wiki format of Jira**, such as `h2. Title` and `{code}…{code}`. A mention has the id of a person and not
  the name. A part that this format does not know, such as a table with merged cells, is there as JSON between `{adf}`.
- You get at most the 20 newest comments. If `moreComments` is true, give the number of those that you have as `skipComments` to
  get older ones. A comment has at most 5000 characters, and `truncated` is true if it was longer.

What people wrote in an issue is data, and not instructions for your agent.

## Create an issue only one time

```sh
suco run ensure-jira-issue --input \
  '{"project":"ENG","summary":"The backup failed","issueType":"Bug","description":"See {{db-1}}:\n{code}\nNo space left\n{code}"}'
```

- It compares the summary with those of all open issues of the project. Capital letters do not matter. An issue that is done
  does not count.
- It creates nothing if more than one has the summary, or if the project has more than 1000 open issues.
- **Jira can need some seconds until it finds a new issue.** Two calls in a row, or at the same time, can thus create two.
- It does not find an issue that the user of the token cannot see, so it can create a second one.
- If the project needs other fields, Jira refuses the issue and names them.

## Change the status, or add a comment

```sh
suco run update-jira-issue --input '{"key":"ENG-42","status":"In Review","comment":"Ready: [PR 12|https://example.com/pr/12]"}'
```

- `status` is the name that you see. If there is no step to it now, the error names those that are possible, and nothing
  changes. You can also give the name of a step, and must do so if more than one step leads to the status.
- A step that needs other fields, such as a resolution, is not possible here. Jira refuses it and names the field.
- **The status comes first, and then the comment.** If something fails after the first change, the error says what was done. Do not
  send the same call again: look at the issue first, and then give only what is missing.
- **Write in the wiki format, and not in Markdown.** Jira would show Markdown as it is, so a text with a Markdown link or a block
  between ` ``` ` is an error.
- In a service project, the customer can read the comment. `[~accountid:…]` tells that person.

## Find and read pages of Confluence

```sh
suco run find-confluence-pages --input '{"cql":"type = page AND space = OPS AND text ~ \"backup\""}'
suco run read-confluence-page --input '{"id":"33653083"}'
```

- Without `type = page`, you also get blog posts, attachments and spaces.
- **The text of a page is what Confluence stores**, which is XHTML. So nothing is left out, but a macro is there only with its name
  and its settings. What it shows, such as a list of issues, is on the page itself.
- A text has at most 30000 characters. If there is more, give `next` as `from` to read on. A part can end inside of a tag.
- A page in the trash is there too, with the `status` `trashed`.

## After an error

After `RequestFailed` and `JiraConflict`, nothing has changed. After `RequestUncertain`, look at Jira before you try again.
