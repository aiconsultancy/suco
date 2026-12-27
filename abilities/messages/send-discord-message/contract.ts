import { Schema } from "effect";
import { Ability } from "suco";
import { chars, MESSAGE_ERRORS } from "../_messages/index.ts";

export class SendDiscordMessage extends Ability("send-discord-message", {
  description:
    "Send a message to the Discord channel of a webhook. It pings nobody, also with @everyone.",
  effect: "destroys",
  input: {
    content: chars(2000, "Message text"),
  },
  output: {
    messageId: Schema.String,
  },
  errors: MESSAGE_ERRORS,
  secrets: {
    DISCORD_WEBHOOK_URL:
      "the full address of a Discord channel webhook, from Channel Settings > Integrations > Webhooks",
  },
}) {}
