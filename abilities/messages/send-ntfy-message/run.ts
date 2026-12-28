// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, identity, Option, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { ifSet } from "suco";
import { makeWrite, RequestFailed } from "suco/http";
import { SendNtfyMessage } from "./contract.ts";

const Reply = Schema.fromJsonString(Schema.Struct({ id: Schema.String }));

const secure = ({ protocol, hostname }: URL) =>
  protocol === "https:" ||
  (protocol === "http:" && /^(?:127(?:\.\d{1,3}){3}|\[::1\])$/u.test(hostname));

export const SendNtfyMessageImplementation = SendNtfyMessage.implement(
  Effect.gen(function* () {
    const server = yield* Config.String("NTFY_URL").pipe(
      Config.withDefault("https://ntfy.sh"),
    );
    const write = yield* makeWrite;

    return Effect.fn(function* ({ requirePrivate, ...message }, { secrets }) {
      const token = yield* ifSet(secrets.NTFY_ACCESS_TOKEN);
      const url = URL.parse(server);
      if (
        requirePrivate &&
        (!url ||
          !secure(url) ||
          /(^|\.)ntfy\.sh\.?$/iu.test(url.hostname) ||
          Option.isNone(token))
      ) {
        return yield* RequestFailed.make({
          host: url?.hostname ?? "ntfy",
          reason:
            "Set NTFY_URL to a private HTTPS server and NTFY_ACCESS_TOKEN to its token",
        });
      }
      const { id } = yield* write(
        HttpClientRequest.post(server).pipe(
          Option.match(token, {
            onNone: () => identity,
            onSome: (value) => HttpClientRequest.bearerToken(value),
          }),
          HttpClientRequest.bodyJsonUnsafe(message),
        ),
        Reply,
      );
      return { messageId: id };
    });
  }),
);
