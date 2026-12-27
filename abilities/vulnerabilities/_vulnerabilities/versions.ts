// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Config, Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import { makeRead } from "suco/http";

const { Boolean, NonEmptyArray, optionalKey, String, Struct } = Schema;
const Version = Struct({
  versionKey: Struct({ version: String }),
  publishedAt: optionalKey(String),
  isDefault: Boolean,
  isDeprecated: Boolean,
  deprecatedReason: String,
});
const Reply = Schema.fromJsonString(
  Struct({ versions: NonEmptyArray(Version) }),
);

/** Make a function that asks deps.dev which versions of a package somebody published. */
export const makeReadVersions = Effect.gen(function* () {
  const read = yield* makeRead;
  const server = yield* Config.String("DEPS_DEV_URL").pipe(
    Config.withDefault("https://api.deps.dev"),
  );
  return (one: { readonly ecosystem: string; readonly name: string }) => {
    const system = one.ecosystem === "crates.io" ? "cargo" : one.ecosystem;
    const address = `${server}/v3/systems/${encodeURIComponent(system)}/packages/${encodeURIComponent(one.name)}`;
    const reply = read(HttpClientRequest.get(address), Reply);
    return Effect.map(reply, ({ versions }) => versions);
  };
});
