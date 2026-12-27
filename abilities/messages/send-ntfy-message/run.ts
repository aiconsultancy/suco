// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, identity, Option, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { ifSet } from "suco";
import { makeWrite } from "suco/http";
import { SendNtfyMessage } from "./contract.ts";

const Reply = Schema.fromJsonString(Schema.Struct({ id: Schema.String }));

export const SendNtfyMessageImplementation = SendNtfyMessage.implement(
  Effect.gen(function* () {
    const server = yield* Config.String("NTFY_URL").pipe(
      Config.withDefault("https://ntfy.sh"),
    );
    const write = yield* makeWrite;

    return Effect.fn(function* (message, { secrets }) {
      const token = yield* ifSet(secrets.NTFY_ACCESS_TOKEN);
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
