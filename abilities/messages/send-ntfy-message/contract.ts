import { Schema } from "effect";
import { Ability } from "suco";
import { bytes, MESSAGE_ERRORS } from "../_messages/index.ts";

export class SendNtfyMessage extends Ability("send-ntfy-message", {
  description:
    "Send a notification to an ntfy topic. On ntfy.sh, everybody who knows the name of the topic can read it.",
  effect: "destroys",
  input: {
    topic: Schema.NonEmptyString.check(
      Schema.isMaxLength(64),
      Schema.isPattern(/^[A-Za-z0-9_-]+$/u),
    ).annotate({
      description: "Topic name, 1 to 64 letters, digits, _ and -",
    }),
    message: bytes(4096, "Notification body"),
    requirePrivate: Schema.optionalKey(Schema.Boolean).annotate({
      description:
        "Require a token and HTTPS outside ntfy.sh. HTTP is only for loopback IP addresses. Check topic permissions separately",
    }),
    title: Schema.optionalKey(bytes(1024, "Notification title")),
    priority: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
    ).annotate({
      description: "1 is lowest and 5 is highest, and the default is 3",
    }),
    tags: Schema.Array(Schema.NonEmptyString)
      .pipe(Schema.optionalKey)
      .annotate({
        description: "Tag names or emoji, shown with the notification",
      }),
  },
  output: {
    messageId: Schema.String,
  },
  errors: MESSAGE_ERRORS,
  secrets: {
    NTFY_ACCESS_TOKEN:
      "an access token of the ntfy server, needed only if the server asks for one",
  },
}) {}
