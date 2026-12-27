import { Schema } from "effect";
import { Ability } from "suco";
import { chars, MESSAGE_ERRORS } from "../_messages/index.ts";

export class SendTelegramMessage extends Ability("send-telegram-message", {
  description:
    "Send a message to a Telegram chat or channel, as a bot that is a member of it.",
  effect: "destroys",
  input: {
    chat: Schema.NonEmptyString.annotate({
      description:
        "The id of the chat, or the name of the channel such as @mychannel",
    }),
    text: chars(4096, "Plain text"),
  },
  output: {
    messageId: Schema.Number,
    chatId: Schema.Number,
  },
  errors: MESSAGE_ERRORS,
  secrets: {
    TELEGRAM_BOT_TOKEN:
      "a token of the Telegram bot, from @BotFather in Telegram",
  },
}) {}
