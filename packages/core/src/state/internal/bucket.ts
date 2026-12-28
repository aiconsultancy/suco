// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Effect, Layer, Option, Schema } from "effect";
import { type Digest, type Mac, SecureRandom } from "effect/crypto";
import type { HttpClient } from "effect/http";
import { AbilityStates } from "../service.ts";
import { makeAzure } from "./azure.ts";
import { failed } from "./object.ts";
import { makeBucket } from "./s3.ts";
import { optimisticSlot } from "./slot.ts";

/** Parts of only these characters are the same in an address, in a key and in a signature. */
const PART = "(?!\\.{1,2}(?:/|$))[\\w.~@+-]+";
const PATH = `${PART}(?:/${PART})*`;
const CONTAINER = "[a-z0-9](?:[a-z0-9]|-(?!-)){1,61}[a-z0-9]";
const ADDRESS = new RegExp(
  `^(?:s3://([a-z\\d][a-z\\d.-]+)|azure://([a-z0-9]{3,24})/(${CONTAINER}))(?:/(${PATH}))?/?$`,
  "u",
);
/** Where a bucket keeps the state. */
export const BucketAddress = Schema.String.check(
  Schema.isPattern(ADDRESS, {
    message: "Expected s3://bucket/prefix or azure://account/container/prefix",
  }),
);
/** The name of a project that is the same on each computer. */
export const ProjectName = Schema.String.check(
  Schema.isPattern(new RegExp(`^${PATH}$`, "u"), {
    message:
      "Expected a name such as shop or github.com/owner/shop. It can have letters, digits and . _ ~ @ + -",
  }),
);

/** What is in an object. */
const Body = Schema.Struct({
  /** Give each write its own ETag even if the value repeats. */
  version: Schema.String,
  /** It is not there if the ability remembers nothing. */
  state: Schema.optionalKey(Schema.Json),
});
type Body = typeof Body.Type;
const decodeBody = Schema.decodeEffect(Schema.fromJsonString(Body));
const encodeBody = Schema.encodeEffect(Schema.fromJsonString(Body));
const Json = Schema.fromJsonString(Schema.Json);
const encodeJson = Schema.encodeEffect(Json);
const decodeJson = Schema.decodeEffect(Json);
/** The condition that there is no object yet. */
const NEW = undefined;
/** No object has this version. */
const OTHER = `"${"0".repeat(32)}"`;
const NOTHING: Body = { version: "empty" };

/**
 * Keep state in S3 or Azure Blob Storage for all computers that have the same
 * `address`. Each ability has an object of its own for each project. Nothing here deletes an object
 * or locks one: a write says which version it replaces, and the service refuses it if there is
 * another one.
 */
export const bucketStatesLayer = <E extends { readonly message: string }, R>(
  address: string,
  project: Effect.Effect<string, E, R>,
) =>
  Layer.effect(
    AbilityStates,
    Effect.gen(function* () {
      const { uuidV4 } = yield* SecureRandom.SecureRandom;
      const context = yield* Effect.context<
        Digest.Digest | HttpClient.HttpClient | Mac.Mac | R
      >();
      const [, bucket, account, container, prefix] =
        ADDRESS.exec(address) ?? [];
      // Only an ability with state needs the keys, so all others work without them.
      const open = Effect.gen(function* () {
        if (bucket !== undefined) {
          return yield* makeBucket(address, bucket);
        }
        if (account !== undefined && container !== undefined) {
          return yield* makeAzure(address, account, container);
        }
        return yield* failed("Invalid bucket address");
      });
      const opened = yield* Effect.result(open);
      const inBucket = Effect.fromResult(opened);
      const keyOf = (...parts: ReadonlyArray<string>) =>
        [...(prefix === undefined ? [] : [prefix]), ...parts].join("/");

      const probeKey = keyOf("conditions");

      /** False only when the service refused the change. */
      const put = Effect.fnUntraced(function* (
        key: string,
        expected: string | undefined,
        body: Body,
      ) {
        const store = yield* inBucket;
        return (
          (yield* store.put(
            key,
            yield* encodeBody(body),
            expected,
            key === probeKey,
          )) === "stored"
        );
      });

      /** Some services write without a look at the condition. Then a change of somebody else would be gone. */
      const mustRefuse = Effect.fnUntraced(function* (
        expected: string | undefined,
      ) {
        if (yield* put(probeKey, expected, NOTHING)) {
          return yield* failed(
            `${address} ignores ${expected === undefined ? "if-none-match" : "if-match"}, so changes would get lost. Suco cannot use it`,
          );
        }
      });
      const checkNew = put(probeKey, NEW, NOTHING).pipe(
        // It is there now.
        Effect.andThen(mustRefuse(NEW)),
      );
      const check = yield* Effect.cached(
        checkNew.pipe(Effect.andThen(mustRefuse(OTHER))),
      );

      const get = Effect.fnUntraced(function* (key: string) {
        const store = yield* inBucket;
        const found = yield* store.get(key);
        if (found === "missing") {
          return { ...NOTHING, etag: undefined };
        }
        if (found === "hidden") {
          return undefined;
        }
        return { ...(yield* decodeBody(found.text)), etag: found.etag };
      });
      /**
       * Find out what a 403 means. A new object can only be there after this if there was none, so
       * the state of somebody is never taken for an empty one.
       */
      const create = Effect.fnUntraced(function* (key: string) {
        yield* check;
        yield* put(key, NEW, NOTHING);
        const found = yield* get(key);
        return found?.etag === undefined
          ? yield* failed(`Cannot verify access to ${key} after HTTP 403`)
          : found;
      });

      return {
        slot: (ability, scope) => {
          const group =
            scope === "user"
              ? Effect.succeed(account === undefined ? "user" : "user/shared")
              : Effect.map(project, (name) => {
                  // Preserve S3 keys. Azure stores a literal %2F, not a path separator.
                  const segment =
                    account === undefined
                      ? name
                      : name.replaceAll("%", "%25").replaceAll("/", "%2F");
                  return `projects/${segment}`;
                });
          const object = group.pipe(
            Effect.map((name) =>
              keyOf(name, `${ability.replaceAll("/", "~")}.json`),
            ),
            Effect.provideContext(context),
          );
          return optimisticSlot<{
            readonly etag: string | undefined;
            readonly text: Option.Option<string>;
          }>(
            ability,
            Effect.map(object, (key) => ({
              read: Effect.gen(function* () {
                const { state, etag } =
                  (yield* get(key)) ?? (yield* create(key));
                const text = yield* Option.fromUndefinedOr(state).pipe(
                  Option.map(encodeJson),
                  Effect.transposeOption,
                );
                return { etag, text };
              }).pipe(Effect.provideContext(context)),
              swap: Effect.fnUntraced(function* ({ etag }, after) {
                yield* check;
                const version = yield* uuidV4();
                const body = Option.isNone(after)
                  ? { version }
                  : { version, state: yield* decodeJson(after.value) };
                return yield* put(key, etag, body);
              }, Effect.provideContext(context)),
            })),
          );
        },
      };
    }),
  );
