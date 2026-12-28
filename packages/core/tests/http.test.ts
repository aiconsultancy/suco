// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { expect, test } from "bun:test";
import { Effect, Fiber, Queue, Schema, Tracer } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { TestClock } from "effect/testing";
import { makeRead, makeWrite } from "suco/http";

const Reply = Schema.fromJsonString(Schema.Struct({ id: Schema.Int }));
const KEY = "key-in-the-address";
const { post } = HttpClientRequest;

type Answer = readonly [number, string?, Record<string, string>?];

/** A server that gives these answers one after the other, and the last one again and again. */
const serve = Effect.fnUntraced(function* (...answers: ReadonlyArray<Answer>) {
  const asked: Array<string> = [];
  const arrivals = yield* Queue.unbounded<void>();
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        port: 0,
        fetch: ({ url }) => {
          const [status, body, headers = {}] = answers[asked.length] ??
            answers.at(-1) ?? [404];
          asked.push(url);
          Queue.offerUnsafe(arrivals, undefined);
          return new Response(body, { status, headers });
        },
      }),
    ),
    (one) => Effect.promise(() => one.stop(true)),
  );
  return {
    asked,
    arrived: Queue.take(arrivals),
    url: `${server.url.origin}/${KEY}`,
    host: server.url.host,
  };
});

const run = <A, E>(effect: Effect.Effect<A, E, never>) =>
  Effect.runPromise(effect);

/** The delay of the next retry, or failure if the request ends first. */
const retryDelay = <A, E>(fiber: Fiber.Fiber<A, E>) =>
  Effect.gen(function* () {
    const nextDelay = () =>
      TestClock.testClockWith((clock) =>
        Effect.sync(() => {
          const { sleeps, timestamp } = clock.stateUnsafe();
          // One sleep is the 30 second timeout of the request. The retry is another.
          if (sleeps.length < 2) {
            return undefined;
          }
          const earliest = Math.min(...sleeps.map(([at]) => at));
          return earliest - timestamp;
        }),
      );
    const poll = Effect.gen(function* () {
      while (true) {
        const delay = yield* nextDelay();
        if (delay !== undefined) {
          return { _tag: "retry" as const, delay };
        }
        yield* TestClock.withLive(Effect.sleep("1 millis"));
      }
    });
    const ended = Fiber.await(fiber).pipe(
      Effect.map(() => ({ _tag: "ended" as const })),
    );
    return yield* Effect.race(poll, ended);
  });

test.each<[string, "read" | "write", ReadonlyArray<Answer>, number, object]>([
  ["an answer", "read", [[200, '{"id":1}']], 1, { id: 1 }],
  [
    "a busy service that is ready soon",
    "read",
    [[429, "", { "retry-after": "1" }], [503], [200, '{"id":2}']],
    3,
    { id: 2 },
  ],
  [
    "a busy service that wants more time",
    "read",
    [[429, " slow ", { "retry-after": "60" }]],
    1,
    {
      _tag: "RequestFailed",
      status: 429,
      reason: "HTTP 429: wait 60 before you try again: slow",
    },
  ],
  [
    "a busy service, for a change",
    "write",
    [[429, "", { "retry-after": "1" }]],
    1,
    { _tag: "RequestFailed", status: 429 },
  ],
  [
    "a refusal",
    "write",
    [[422, "no name"]],
    1,
    { _tag: "RequestFailed", reason: "HTTP 422: no name" },
  ],
  [
    "a long refusal",
    "read",
    [[404, "x".repeat(10_000)]],
    1,
    { _tag: "RequestFailed", reason: `HTTP 404: ${"x".repeat(10_000)}` },
  ],
  [
    "a longer one, where a cut could end inside a secret",
    "read",
    [[404, "x".repeat(10_001)]],
    1,
    { _tag: "RequestFailed", reason: "HTTP 404" },
  ],
  [
    "a long page for people",
    "read",
    [[404, `\n<!doctype html>${"x".repeat(2000)}`]],
    1,
    { _tag: "RequestFailed", reason: "HTTP 404" },
  ],
  [
    "a time that is up between the servers",
    "write",
    [[408]],
    1,
    { _tag: "RequestUncertain", status: 408 },
  ],
  [
    "an answer without an end",
    "read",
    [[200, "x".repeat(11_000_000)]],
    1,
    { _tag: "RequestFailed", reason: "The answer is larger than 10 MB" },
  ],
  [
    "a mistake of the service",
    "write",
    [[500]],
    1,
    {
      _tag: "RequestUncertain",
      reason: expect.stringContaining("look there before you try again"),
    },
  ],
  [
    "another answer to a change",
    "write",
    [[200, "<html>"]],
    1,
    { _tag: "RequestUncertain", status: 200 },
  ],
  [
    "another answer to a question",
    "read",
    [[200, "<html>"]],
    1,
    { _tag: "RequestFailed", status: 200 },
  ],
  [
    "a redirect",
    "write",
    [[307, "", { location: "/other" }]],
    1,
    { _tag: "RequestUncertain", status: 307 },
  ],
])("%s", (_, how, answers, times, expected) =>
  run(
    Effect.gen(function* () {
      const spans: Array<string> = [];
      const tracer = Tracer.make({
        span: (options) => {
          spans.push(options.name);
          return new Tracer.NativeSpan(options);
        },
      });
      const { asked, arrived, url, host } = yield* serve(...answers);
      const send: Effect.Success<typeof makeWrite> = yield* how === "read"
        ? makeRead
        : makeWrite;
      const fiber = yield* send(post(url), Reply).pipe(
        Effect.catch(({ _tag, ...why }) => {
          expect(why.host).toBe(host);
          return Effect.succeed({
            _tag,
            status: why.status,
            reason: why.reason,
          });
        }),
        Effect.withTracer(tracer),
        Effect.forkChild,
      );
      for (let i = 0; i < times; i += 1) {
        yield* arrived;
        if (i < times - 1) {
          const next = yield* retryDelay(fiber);
          if (next._tag === "ended") {
            return yield* Effect.die(
              new Error("The request ended before its next try"),
            );
          }
          expect(next.delay).toBe(1000);
          yield* TestClock.adjust("1 second");
        }
      }
      const result = yield* Fiber.join(fiber);
      expect<unknown>(result).toMatchObject(expected);
      expect(asked).toHaveLength(times);
      expect(Bun.inspect([result, spans])).not.toContain(KEY);
      expect(spans).toEqual([]);
    }).pipe(
      Effect.scoped,
      Effect.provide([FetchHttpClient.layer, TestClock.layer()]),
    ),
  ),
);

test("a change that was not sent is another error than a lost connection", () =>
  run(
    Effect.gen(function* () {
      const write = yield* makeWrite;
      const tagOf = (url: string) =>
        write(post(url), Schema.String).pipe(
          Effect.flip,
          Effect.map(({ _tag }) => _tag),
        );
      expect(yield* tagOf("http://127.0.0.1:1/a")).toBe("RequestFailed");
      expect(yield* tagOf("nowhere")).toBe("RequestFailed");
      const cut = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          data: (socket) => {
            socket.end();
          },
        },
      });
      expect(yield* tagOf(`http://127.0.0.1:${String(cut.port)}`)).toBe(
        "RequestUncertain",
      );
      cut.stop(true);
      // An answer without a body.
      const { url } = yield* serve([204]);
      expect(yield* write(post(url), Schema.String)).toBe("");
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  ));

test("a change is sent once, also after a read on the same connection", () =>
  run(
    Effect.gen(function* () {
      const asked: Array<string> = [];
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.listen({
            hostname: "127.0.0.1",
            port: 0,
            data: "",
            socket: {
              open: (socket) => {
                socket.data = "";
              },
              data: (socket, bytes) => {
                socket.data += String(bytes);
                if (!socket.data.endsWith("\r\n\r\n")) {
                  return;
                }
                const [method = ""] = socket.data.split(" ");
                socket.data = "";
                asked.push(method);
                if (method === "GET") {
                  socket.write("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
                } else {
                  // The service did it, and its answer got lost.
                  socket.end();
                }
              },
            },
          }),
        ),
        (one) => Effect.sync(() => one.stop(true)),
      );
      const url = `http://127.0.0.1:${String(server.port)}`;
      yield* (yield* makeRead)(HttpClientRequest.get(url), Schema.String);
      const write = yield* makeWrite;
      for (const change of [HttpClientRequest.delete, HttpClientRequest.put]) {
        const lost = write(change(url), Schema.String);
        expect((yield* Effect.flip(lost))._tag).toBe("RequestUncertain");
      }
      expect(asked).toEqual(["GET", "DELETE", "PUT"]);
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  ));

test.each([
  ["no answer", () => Effect.never],
  [
    "an answer that does not end",
    (request: HttpClientRequest.HttpClientRequest) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(new ReadableStream())),
      ),
  ],
])("%s: the time is up after 30 seconds", (_, answer) =>
  run(
    Effect.gen(function* () {
      const request = HttpClientRequest.get("https://api.example.com");
      const tags = yield* Effect.all(
        [
          (yield* makeRead)(request, Schema.String).pipe(Effect.flip),
          (yield* makeWrite)(request, Schema.String).pipe(Effect.flip),
        ],
        { concurrency: 2 },
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("30 seconds");
      expect(yield* Fiber.join(tags)).toMatchObject([
        { _tag: "RequestFailed", reason: "No answer in 30 seconds" },
        { _tag: "RequestUncertain" },
      ]);
    }).pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request) => answer(request)),
      ),
      Effect.provide(TestClock.layer()),
    ),
  ),
);

test("a request that cannot be written was not sent", () =>
  run(
    Effect.gen(function* () {
      const write = yield* makeWrite;
      expect(
        yield* Effect.flip(
          write(post("https://api.example.com"), Schema.String),
        ),
      ).toMatchObject({ _tag: "RequestFailed" });
    }).pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.EncodeError({ request }),
            }),
          ),
        ),
      ),
    ),
  ));
