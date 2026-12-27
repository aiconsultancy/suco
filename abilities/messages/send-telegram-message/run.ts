// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { makeWrite } from "suco/http";
import { SendTelegramMessage } from "./contract.ts";

const Reply = Schema.Struct({
  result: Schema.Struct({
    message_id: Schema.Int,
    chat: Schema.Struct({ id: Schema.Int }),
  }),
}).pipe(Schema.fromJsonString);

export const SendTelegramMessageImplementation = SendTelegramMessage.implement(
  Effect.gen(function* () {
    const server = yield* Config.String("TELEGRAM_API_URL").pipe(
      Config.withDefault("https://api.telegram.org"),
    );
    const write = yield* makeWrite;

    return Effect.fn(function* ({ chat, text }, { secrets }) {
      const token = Redacted.value(yield* secrets.TELEGRAM_BOT_TOKEN);
      const { result } = yield* write(
        HttpClientRequest.post(server).pipe(
          HttpClientRequest.appendUrl(`bot${token}/sendMessage`),
          HttpClientRequest.bodyJsonUnsafe({ chat_id: chat, text }),
        ),
        Reply,
      );
      return { messageId: result.message_id, chatId: result.chat.id };
    });
  }),
);
