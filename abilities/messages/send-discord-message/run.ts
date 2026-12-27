// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { makeWrite, RequestFailed, RequestUncertain } from "suco/http";
import { SendDiscordMessage } from "./contract.ts";

const Reply = Schema.fromJsonString(Schema.Struct({ id: Schema.String }));
const PATH = /^\/api\/(?:v\d+\/)?webhooks\/\d+\/(?<token>[\w.-]+)$/u;

export const SendDiscordMessageImplementation = SendDiscordMessage.implement(
  Effect.gen(function* () {
    const server = yield* Config.String("DISCORD_API_URL").pipe(
      Config.withDefault("https://discord.com"),
      Config.map((address) => address.replace(/\/+$/u, "")),
    );
    const write = yield* makeWrite;

    return Effect.fn(function* ({ content }, { secrets }) {
      const webhook = Redacted.value(
        yield* secrets.DISCORD_WEBHOOK_URL,
      ).replace(/^https:\/\/discordapp\.com\//u, "https://discord.com/");
      const token = webhook.startsWith(`${server}/`)
        ? PATH.exec(webhook.slice(server.length))?.groups?.["token"]
        : undefined;
      if (token === undefined) {
        return yield* RequestFailed.make({
          host: URL.parse(server)?.host ?? server,
          reason: "DISCORD_WEBHOOK_URL is not a webhook address of Discord",
        });
      }
      // Suco hides the whole address, but not this part of it.
      const hide = <W extends { readonly reason: string }>(why: W) => ({
        ...why,
        reason: why.reason.replaceAll(token, "<redacted>"),
      });
      const { id } = yield* write(
        HttpClientRequest.post(webhook).pipe(
          HttpClientRequest.setUrlParam("wait", "true"),
          HttpClientRequest.bodyJsonUnsafe({
            content,
            allowed_mentions: { parse: [] },
          }),
        ),
        Reply,
      ).pipe(
        Effect.catchTags({
          RequestFailed: (why) => RequestFailed.make(hide(why)),
          RequestUncertain: (why) => RequestUncertain.make(hide(why)),
        }),
      );
      return { messageId: id };
    });
  }),
);
