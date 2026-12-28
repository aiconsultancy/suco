// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { ConfigProvider, Effect, Layer, Option, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { AbilityStates, type StateSlot } from "suco/state";
import { d1StatesLayer } from "../src/d1.ts";

const account = "0123456789abcdef0123456789abcdef";
const database = "12345678-1234-4234-8234-123456789abc";
const decode = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ sql: Schema.String, params: Schema.Array(Schema.String) }),
  ),
);
const fixture = Effect.fnUntraced(function* (fault = "") {
  const db = yield* Effect.acquireRelease(
    Effect.sync(() => new Database(":memory:")),
    (one) => Effect.sync(() => one.close()),
  );
  const writes: Array<number> = [];
  const preparations: Array<string> = [];
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      expect(request.method).toBe("POST");
      expect(request.url).toBe(
        `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database}/query`,
      );
      expect(request.headers["authorization"]).toBe("Bearer secret");
      if (request.body._tag !== "Uint8Array") {
        return yield* Effect.die("Missing body");
      }
      const { sql, params } = yield* decode(
        new TextDecoder().decode(request.body.body),
      ).pipe(Effect.orDie);
      if (sql.startsWith("CREATE")) {
        preparations.push(sql);
        if (fault === "prepare" && preparations.length === 1) {
          return HttpClientResponse.fromWeb(
            request,
            new Response(null, { status: 503 }),
          );
        }
      }
      const read = sql.startsWith("SELECT");
      const results = read ? db.query(sql).all(...params) : [];
      const changes = read ? 0 : db.query(sql).run(...params).changes;
      const reply = (response: Response) =>
        HttpClientResponse.fromWeb(request, response);
      if (fault === "optional" && (read || sql.startsWith("CREATE"))) {
        return reply(
          Response.json({
            success: true,
            errors: [],
            result: [{ success: true, results }],
          }),
        );
      }
      if (!read && !sql.startsWith("CREATE")) {
        writes.push(changes);
        if (fault === "lost") {
          return reply(new Response("secret", { status: 503 }));
        }
        if (fault === "malformed") {
          return reply(
            Response.json({
              success: true,
              errors: [],
              result: [{ success: true, results: [], meta: {} }],
            }),
          );
        }
      }
      return reply(
        Response.json({
          success: true,
          errors: [],
          result: [{ success: true, results, meta: { changes } }],
        }),
      );
    }),
  );
  const states = (name: string) =>
    AbilityStates.pipe(
      Effect.provide(
        d1StatesLayer(`d1://${account}/${database}`, Effect.succeed(name)).pipe(
          Layer.provide([
            Layer.succeed(HttpClient.HttpClient, http),
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({ CLOUDFLARE_API_TOKEN: "secret" }),
            ),
          ]),
        ),
      ),
    );
  return {
    a: yield* states("shop"),
    b: yield* states("other"),
    writes,
    preparations,
  };
});
const increment = (slot: StateSlot) =>
  slot.modify((before) =>
    Effect.as(Effect.yieldNow, [
      undefined,
      Option.some(Number(Option.getOrElse(before, () => 0)) + 1),
    ] as const),
  );

test("D1 caches only successful preparation in the same layer", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { a, preparations, writes } = yield* fixture("prepare");
      const { read } = a.slot("watch", "project");
      expect((yield* Effect.flip(read)).reason).toContain("503");
      expect(preparations).toHaveLength(1);
      expect(yield* read).toEqual(Option.none());
      expect(yield* read).toEqual(Option.none());
      expect(preparations).toHaveLength(2);
      expect(writes).toEqual([]);
    }).pipe(Effect.scoped),
  ));

test("D1 isolates projects and results, shares user slots and clears one slot", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { a, b } = yield* fixture();
      const state = a.slot("watch", "project");
      const results = a.slot("watch.results", "project");
      yield* increment(state);
      yield* increment(a.slot("watch", "user"));
      expect(yield* results.read).toEqual(Option.none());
      yield* increment(results);
      expect(yield* b.slot("watch", "project").read).toEqual(Option.none());
      expect(yield* b.slot("watch.results", "project").read).toEqual(
        Option.none(),
      );
      yield* state.modify(() =>
        Effect.succeed([undefined, Option.none()] as const),
      );
      expect(yield* state.read).toEqual(Option.none());
      expect(yield* results.read).toEqual(Option.some(1));
      expect(yield* b.slot("watch", "user").read).toEqual(Option.some(1));
    }).pipe(Effect.scoped),
  ));

test("D1 accepts preparation and reads without metadata", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { a } = yield* fixture("optional");
      const slot = a.slot("watch", "project");
      yield* increment(slot);
      expect(yield* slot.read).toEqual(Option.some(1));
    }).pipe(Effect.scoped),
  ));

test("D1 retries concurrent changes only after a zero-row write", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { a, writes } = yield* fixture();
      const slot = a.slot("counter", "project");
      yield* Effect.all(
        Array.from({ length: 8 }, () => increment(slot)),
        { concurrency: 8 },
      );
      expect(writes).toContain(0);
      expect(yield* slot.read).toEqual(Option.some(8));
    }).pipe(Effect.scoped),
  ));

for (const fault of ["lost", "malformed"]) {
  test(`D1 never replays a committed write with a ${fault} reply`, () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { a, writes } = yield* fixture(fault);
        const slot = a.slot("counter", "project");
        const error = yield* Effect.flip(increment(slot));
        expect(error._tag).toBe("StateUnavailable");
        expect(error.reason).not.toContain("secret");
        expect(error.reason).toContain("write may have succeeded");
        expect(error.reason).toContain("Check state");
        if (fault === "lost") {
          expect(error.reason).toContain("HTTP 503");
        }
        expect(writes).toEqual([1]);
        expect(yield* slot.read).toEqual(Option.some(1));
      }).pipe(Effect.scoped),
    ));
}
