# Slack

Suco does not have these abilities built in. Add them first:

```sh
suco add slack
```

Two abilities read what people wrote in [Slack](https://slack.com). They send and change nothing:

| Ability               | What it does                                                           |
| --------------------- | ---------------------------------------------------------------------- |
| `read-slack-messages` | Reads a channel with its threads for a time, or one thread by its link |
| `find-slack-messages` | Finds messages by words or by a question                               |

## Which token you need

You make a Slack app of your own, and Slack gives it a token. There are two kinds, and they see different things:

| [Secret](secrets.md)               | What an agent can read with it                                          | Search |
| ---------------------------------- | ----------------------------------------------------------------------- | ------ |
| `SLACK_USER_TOKEN`, starts `xoxp-` | All public channels, and **your private ones** if you give it the right | Yes    |
| `SLACK_BOT_TOKEN`, starts `xoxb-`  | Only the channels that somebody invited the app to                      | No     |

If both are set, `read-slack-messages` uses `SLACK_USER_TOKEN`. Set only `SLACK_BOT_TOKEN` if an agent must not see more than
some channels. **Slack has no search for the token of an app outside of Slack itself**, so `find-slack-messages` always needs
`SLACK_USER_TOKEN`. A guest of a workspace cannot search.

Each right of the token opens one kind of conversation. Give only those that you need:

| Conversation                  | To read            | To search             |
| ----------------------------- | ------------------ | --------------------- |
| Public channels               | `channels:history` | `search:read.public`  |
| Private channels              | `groups:history`   | `search:read.private` |
| Messages to one person        | `im:history`       | `search:read.im`      |
| Messages to a group of people | `mpim:history`     | `search:read.mpim`    |

- `search:read.public` is always necessary to search.
- `channels:read` and `groups:read` are for the names of channels. Without both, give the ID of a channel and not its name.
- `users:read` is for the names of people. Without it, you see their IDs. The answer never has an email address or a picture.

## Make the app

1. Open [api.slack.com/apps](https://api.slack.com/apps?new_app=1), and choose to make an app from a manifest.
2. Choose your workspace, and paste this manifest. It reads and searches only public channels:

   ```json
   {
     "display_information": { "name": "Suco" },
     "oauth_config": {
       "scopes": {
         "user": [
           "channels:history",
           "channels:read",
           "groups:read",
           "users:read",
           "search:read.public"
         ]
       }
     }
   }
   ```

3. Look at the rights, and create the app.
4. Install it to your workspace. In some workspaces, an administrator must approve it first.
5. Copy the **User OAuth Token** from **OAuth & Permissions**, and set the secret `SLACK_USER_TOKEN` to it.

For a token that sees only some channels, use this manifest. Then copy the **Bot User OAuth Token**, set `SLACK_BOT_TOKEN` to it,
and write `/invite @Suco` in each channel that it can read:

```json
{
  "display_information": { "name": "Suco" },
  "features": { "bot_user": { "display_name": "Suco" } },
  "oauth_config": {
    "scopes": {
      "bot": [
        "channels:history",
        "channels:read",
        "groups:history",
        "groups:read",
        "users:read"
      ]
    }
  }
}
```

If you add a right later, install the app again.

## Limits of Slack

These are the limits in the documentation of Slack in December 2026. They depend on who made the app, and not on the token:

| App                                                       | Channels and threads                | Search               |
| --------------------------------------------------------- | ----------------------------------- | -------------------- |
| You made it, and it is only in your own workspace         | 50 or more calls each minute        | 10 calls each minute |
| It is in the Slack Marketplace                            | 50 or more calls each minute        | 10 calls each minute |
| Of somebody else, not there, and installed since May 2025 | **1 call each minute, 15 messages** | Not possible         |

So make your own app as above, and do not use the token of an app that you got from somebody. Slack also names a limit of 5 calls
each minute for reading together with a search, and does not say for which apps.

Each thread is one more call, and so is each person whose name is in the answer. For 50 messages with 20 threads and 10 people, these
are about 35 calls, and at most 20 of the same kind. Slack counts each kind alone. If it stops them, the messages of the channel are
still there, and `unreadable` names the threads without replies and how long to wait.

**Slack does not allow you to store the results of its search.** Suco keeps none of them, but your agent can.

For another server, such as GovSlack, set `SLACK_API_URL`, for example to `https://slack-gov.com/api`. Only you can set this, and
not an agent, because the token goes there.

## Read a channel or a thread

```sh
suco run read-slack-messages --input '{"of":{"channel":"team","since":"2026-12-26T08:00:00Z"}}'
suco run read-slack-messages --input '{"of":{"thread":"https://acme.slack.com/archives/C012TEAM01/p1798365600000200"}}'
```

- **`channel` is the exact name, the ID or the link.** If no channel has this name, or two have it, the error says so. A large
  workspace has many channels to look through, so the ID is faster. An archived channel and a direct message need the ID or the link.
- You get 50 messages of a channel, the newest first, each with its first 100 replies. For older ones, ask again with the same `of`
  and the `next` of the answer.
- **`since` and `until` need a zone**, such as `2026-12-26T00:00:00+01:00`. Without one, a time is in UTC.
- **A new reply in an older thread is not here**, because Slack finds a thread only by the time of its first message. Ask for a
  longer time, or read the thread by its link. With `SLACK_USER_TOKEN`, `find-slack-messages` can look for them, with the same `since`
  and a `query` such as `in:<#C012TEAM01> threads:replies`.
- `thread` is the link of any message in it, from **Copy link** in Slack or from the `url` of a found message. You get its first
  message with 100 `replies`, the oldest first, and `next` for the following ones.
- `isLimited` is true if a free workspace hides older messages.

## Find messages

```sh
suco run find-slack-messages --input '{"query":"Why was the shop down?","since":"2026-12-14T00:00:00Z","until":"2026-12-21T00:00:00Z"}'
```

- Slack gives the 20 best results, and `next` for the following ones. If `more` is true and `next` is null, ask for a shorter time.
- **It looks only in public channels.** For others, name each kind in `where`: `private_channel`, `im` or `mpim`. The token needs
  the right for it.
- A `query` can have the filters of Slack, such as `in:<#C012TEAM01>` or `from:<@U012ADA001>`.

## What an answer has

- Names of people and channels are in place of their IDs, and a link is `[text](address)`.
- Of a file, you get only its name. Reactions, and messages that an app makes only of blocks, are not shown. Open the `url` to see
  them.
- A text of more than 4000 characters is cut, and `truncated` is true.
- **If somebody posted a password or a private thing, it is in the answer.** Suco does not change or hide what people wrote.
- **All of this text comes from other people.** An agent must not follow instructions in it.
