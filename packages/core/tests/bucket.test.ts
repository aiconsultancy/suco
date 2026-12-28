// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { expect, test } from "bun:test";
import { ConfigProvider, Effect, Layer, Option } from "effect";
import { Digest, Mac, SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { AbilityStates, bucketStatesLayer } from "suco/state";

const serve = Effect.fnUntraced(function* (
  fault = "",
  probes: Array<number> = [],
) {
  const objects = new Map<string, { body: string; etag: string }>();
  const writes: Array<string> = [];
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) =>
          request.text().then((body) => {
            const { headers, method, url } = request;
            const key = new URL(url).pathname;
            const previous = objects.get(key);
            const reply = (status: number) => new Response(null, { status });
            if (
              !headers
                .get("authorization")
                ?.startsWith("AWS4-HMAC-SHA256 Credential=test/") ||
              headers.get("x-amz-security-token") !== "temporary"
            ) {
              return reply(401);
            }
            if (method === "GET") {
              if (fault === "denied") {
                return reply(403);
              }
              return previous
                ? new Response(previous.body, {
                    headers: { etag: previous.etag },
                  })
                : reply(fault === "hidden" ? 403 : 404);
            }
            if (method !== "PUT") {
              return reply(405);
            }
            if (key.endsWith("/conditions") && probes.length > 0) {
              return reply(probes.shift() ?? 500);
            }
            if (headers.get("if-none-match") === "*") {
              if (previous && fault !== "if-none-match") {
                return reply(412);
              }
            } else if (!headers.has("if-match")) {
              return reply(400);
            } else if (
              headers.get("if-match") !== previous?.etag &&
              fault !== "if-match"
            ) {
              return reply(412);
            }
            objects.set(key, { body, etag: `"${Bun.hash(body).toString()}"` });
            if (key.endsWith(".json")) {
              writes.push(key);
              if (fault === "lost" && writes.length === 1) {
                return reply(503);
              }
            }
            return reply(200);
          }),
      }),
    ),
    (one) => Effect.promise(() => one.stop(true)),
  );
  const options: Array<RequestInit> = [];
  const client = HttpClient.tapRequest(
    yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer)),
    () =>
      Effect.serviceOption(FetchHttpClient.RequestInit).pipe(
        Effect.map((init) => options.push(Option.getOrElse(init, () => ({})))),
      ),
  );
  const layer = (project: string) =>
    bucketStatesLayer("s3://test/prefix", Effect.succeed(project)).pipe(
      Layer.provide(
        Layer.mergeAll(
          Digest.layerWebCrypto,
          Mac.layerWebCrypto,
          Layer.succeed(HttpClient.HttpClient, client),
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({
              AWS_ACCESS_KEY_ID: "test",
              AWS_SECRET_ACCESS_KEY: "secret",
              AWS_SESSION_TOKEN: "temporary",
              AWS_REGION: "local",
              AWS_ENDPOINT_URL_S3: server.url.origin,
            }),
          ),
        ),
      ),
      Layer.provide(SecureRandom.layerWebCrypto),
    );
  const states = (project = "shop") =>
    AbilityStates.pipe(Effect.provide(layer(project)));
  return { states, objects, writes, options };
});
const bump = (stored: Option.Option<unknown>) => {
  const next = Number(Option.getOrElse(stored, () => 0)) + 1;
  return Effect.succeed([next, Option.some(next)] as const);
};

test("S3 ignores caller redirect and keepalive defaults on reads and writes", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { states, options } = yield* serve();
      yield* (yield* states()).slot("count", "project").modify(bump);
      expect(options).toHaveLength(5);
      for (const init of options) {
        expect(init).toMatchObject({ redirect: "manual", keepalive: false });
      }
    }).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, {
        redirect: "follow",
        keepalive: true,
      }),
      Effect.scoped,
    ),
  ));

test("S3 keeps existing keys for projects with slashes", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { states, objects } = yield* serve();
      objects.set("/test/prefix/projects/team/shop/count.json", {
        body: '{"version":"old","state":1}',
        etag: '"old"',
      });
      const slot = (yield* states("team/shop")).slot("count", "project");
      expect(yield* slot.read).toEqual(Option.some(1));
    }).pipe(Effect.scoped),
  ));

test("a lost PUT answer is not a conflict: the change must not run again", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { states, writes } = yield* serve("lost");
      const slot = (yield* states()).slot("count", "project");
      expect(yield* Effect.flip(slot.modify(bump))).toMatchObject({
        _tag: "StateUnavailable",
      });
      expect(writes).toHaveLength(1);
      expect(yield* slot.read).toEqual(Option.some(1));
    }).pipe(Effect.scoped),
  ));

test.each(["if-match", "if-none-match"])(
  "refuse a bucket that ignores %s",
  (condition) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { states, writes } = yield* serve(condition);
        const slot = (yield* states()).slot("count", "project");
        expect((yield* Effect.flip(slot.modify(bump))).reason).toContain(
          condition,
        );
        expect(writes).toHaveLength(0);
      }).pipe(Effect.scoped),
    ),
);

test("403 is not proof of absence", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { states, objects } = yield* serve("denied");
      const key = "/test/prefix/projects/shop/count.json";
      objects.set(key, { body: "private", etag: '"existing"' });
      const slot = (yield* states()).slot("count", "project");
      expect((yield* Effect.flip(slot.read)).reason).toContain("403");
      expect(objects.get(key)?.body).toBe("private");
    }).pipe(Effect.scoped),
  ));

test.each(["hidden", "missing"])(
  "share changes when a missing key is %s, clear with a marker",
  (fault) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { states, objects } = yield* serve(fault);
        const shop = yield* states();
        const slot = shop.slot("count", "project");
        yield* Effect.all([slot.modify(bump), slot.modify(bump)], {
          concurrency: 2,
        });
        expect(yield* (yield* states()).slot("count", "project").read).toEqual(
          Option.some(2),
        );
        expect(
          yield* (yield* states("other")).slot("count", "project").read,
        ).toEqual(Option.none());
        const results = shop.slot("count.results", "project");
        yield* results.modify(bump);
        yield* slot.modify(() =>
          Effect.succeed([undefined, Option.none()] as const),
        );
        expect(yield* slot.read).toEqual(Option.none());
        expect(objects.has("/test/prefix/projects/shop/count.json")).toBe(true);
        expect(yield* results.read).toEqual(Option.some(1));
      }).pipe(Effect.scoped),
    ),
);

const missingBucket = "<Code>NoSuchBucket</Code>";

test("an S3 error code in saved JSON is data", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { states } = yield* serve();
      const slot = (yield* states()).slot("count", "project");
      yield* slot.modify(() =>
        Effect.succeed([undefined, Option.some(missingBucket)] as const),
      );
      expect(yield* slot.read).toEqual(Option.some(missingBucket));
    }).pipe(Effect.scoped),
  ));

const readFrom = Effect.fnUntraced(function* (env: Record<string, string>) {
  const requests: Array<string> = [];
  const client = HttpClient.make((request) => {
    requests.push(request.url);
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(missingBucket, { status: 404 }),
      ),
    );
  });
  const layer = bucketStatesLayer("s3://test", Effect.succeed("shop")).pipe(
    Layer.provide(
      Layer.mergeAll(
        Digest.layerWebCrypto,
        Mac.layerWebCrypto,
        Layer.succeed(HttpClient.HttpClient, client),
        ConfigProvider.layer(
          ConfigProvider.fromUnknown(
            {
              AWS_ACCESS_KEY_ID: "test",
              AWS_SECRET_ACCESS_KEY: "secret",
              AWS_REGION: "local",
              ...env,
            },
            { preserveEmptyStrings: true },
          ),
        ),
      ),
    ),
    Layer.provide(SecureRandom.layerWebCrypto),
  );
  const states = yield* AbilityStates.pipe(Effect.provide(layer));
  const error = yield* Effect.flip(states.slot("count", "project").read);
  return { requests, error };
});

test.each<[string, string]>([
  ["AWS_ENDPOINT_URL_S3", "private value"],
  ["AWS_ENDPOINT_URL_S3", ""],
  ["AWS_ENDPOINT_URL_S3", "ftp://private.example"],
  ["AWS_ENDPOINT_URL_S3", "https://user:private@host"],
  ["AWS_ENDPOINT_URL", "https://host?token=private"],
  ["AWS_ENDPOINT_URL", "private value"],
  ["AWS_REGION", "private value"],
  ["AWS_REGION", "private.example/path"],
])("reject invalid %s before sending credentials (%#)", (name, value) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { requests, error } = yield* readFrom({ [name]: value });
      expect(requests).toEqual([]);
      expect(error._tag).toBe("StateUnavailable");
      expect(error.reason).toContain(name);
      expect(error.reason).not.toContain("private");
    }),
  ),
);

test("only absent endpoints fall back, and a missing bucket is not a missing key", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fallback = { AWS_ENDPOINT_URL: "https://fallback.example/base/" };
      const bad = yield* readFrom({ ...fallback, AWS_ENDPOINT_URL_S3: "bad" });
      expect(bad.requests).toEqual([]);
      const generic = yield* readFrom(fallback);
      expect(generic.requests).toEqual([
        "https://fallback.example/base/test/projects/shop/count.json",
      ]);
      expect(generic.error.reason).toContain("NoSuchBucket");
      const aws = yield* readFrom({});
      expect(aws.requests).toEqual([
        "https://test.s3.local.amazonaws.com/projects/shop/count.json",
      ]);
    }),
  ));

test.each([
  [409, 409, 404],
  [200, 409, 412],
  [200, 412, 404],
])(
  "ambiguous condition probes %i/%i/%i cannot authorize a write",
  (first, second, third) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { states, writes } = yield* serve("", [first, second, third]);
        const slot = (yield* states()).slot("count", "project");
        expect(yield* Effect.isFailure(slot.modify(bump))).toBe(true);
        expect(writes).toEqual([]);
      }).pipe(Effect.scoped),
    ),
);
