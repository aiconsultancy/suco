# Messages

Suco does not have these abilities built in. Add them first:

```sh
suco add messages
```

Three abilities send a message to people:

| Ability                 | What it does                                            |
| ----------------------- | ------------------------------------------------------- |
| `send-telegram-message` | Send a plain text message to a Telegram chat or channel |
| `send-discord-message`  | Send a message to a Discord channel through a webhook   |
| `send-ntfy-message`     | Send a notification to an ntfy topic                    |

They all have the effect `destroys`, because a message that people have got cannot be taken back.
Each ability sends once, follows no redirect, and never tries again by itself, because a second try
can make a second message.

## Telegram

Make a bot with [@BotFather](https://t.me/BotFather), and add it to the chat or channel. Set the
[secret](secrets.md) `TELEGRAM_BOT_TOKEN` to the token of the bot.

```sh
suco run send-telegram-message --input '{"chat":"@mychannel","text":"The backup is done."}'
```

`chat` is a chat id or a channel username. The text is plain text, with at most 4096 characters.
The token is a part of the address of the request, and an error never shows it.

To use another address than `https://api.telegram.org`, set `TELEGRAM_API_URL`.

## Discord

Make a webhook in the channel under **Settings > Integrations > Webhooks**. Set the
[secret](secrets.md) `DISCORD_WEBHOOK_URL` to its full address.

```sh
suco run send-discord-message --input '{"content":"The backup is done."}'
```

The message has at most 2000 characters. The ability sets `allowed_mentions` to nothing, so the
text pings nobody, also if it contains `@everyone` or a user name.

The address of a webhook starts with `https://discord.com/api/webhooks/`. Suco sends the message nowhere else.

## ntfy

Make a topic on [ntfy.sh](https://ntfy.sh), or on your own ntfy server.

```sh
suco run send-ntfy-message --input '{"topic":"backup-alerts","title":"Backup","message":"The backup is done.","priority":3,"tags":["white_check_mark"]}'
```

- **Everybody who knows the topic name can read it** on ntfy.sh. Do not put secrets in a message
  that goes to a public topic. Use an access token and your own server to keep a topic private.
- The message has at most 4096 bytes, and the title has at most 1024 bytes.
- `priority` is 1 for the lowest and 5 for the highest. The default is 3.
- The setting `NTFY_URL` says which server Suco uses. It is `https://ntfy.sh` if it is not set.
- `requirePrivate: true` refuses ntfy.sh and requires HTTPS and `NTFY_ACCESS_TOKEN`. Only loopback IP
  addresses (`127.0.0.0/8` or `::1`) can use HTTP. Check the read permissions
  on your server yourself. A token does not guarantee a private topic.
  An input cannot choose another server, so the token goes only to your server.
- `NTFY_ACCESS_TOKEN` is the secret that the server needs. Some servers need none. If it is not
  set, the ability sends the request without a token.

## When a message does not go out

- `RequestFailed` means that nothing was sent. `reason` says why, and how long to wait if the service is too busy
  (HTTP 429).
- `RequestUncertain` means that nobody knows if it was sent, for example because no answer came in 30 seconds.
  **Look at the chat or the topic before you try again**, or people can get the message two times.
