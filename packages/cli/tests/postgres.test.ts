import { expect, test } from "bun:test";
import { connect, createServer } from "node:net";
import {
  ConfigProvider,
  Context,
  Effect,
  Layer,
  Option,
  Schedule,
} from "effect";
import { AbilityStates, type StateSlot } from "suco/state";
import { postgresStatesLayer } from "../src/postgres.ts";

// Only point this at a disposable local server with a suco_test database and owner.
const port = Number(process.env["SUCO_TEST_POSTGRES_PORT"]);
const addressOf = (localPort: number) =>
  `postgres://suco_test:disposable@127.0.0.1:${String(localPort)}/suco_test`;
const states = (name: string, localPort = port) =>
  postgresStatesLayer(Effect.succeed(name)).pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          SUCO_STATE_POSTGRES_URL: addressOf(localPort),
        }),
      ),
    ),
    Layer.build,
    Effect.map((context) => Context.get(context, AbilityStates)),
  );
const increment = (slot: StateSlot) =>
  slot.modify((before) =>
    Effect.as(Effect.yieldNow, [
      undefined,
      Option.some(Number(Option.getOrElse(before, () => 0)) + 1),
    ] as const),
  );

test.if(port > 0)(
  "Postgres cancels a timed-out update before the row unlocks and recovers",
  () =>
    Effect.gen(function* () {
      const store = yield* states("shop");
      const key = yield* Effect.sync(() => Bun.randomUUIDv7());
      const slot = store.slot(key, "project");
      yield* increment(slot);
      const lock = yield* Effect.acquireRelease(
        Effect.sync(() => new Bun.SQL(addressOf(port), { max: 1 })),
        (sql) => Effect.promise(() => sql.close({ timeout: 0 })),
      );
      yield* Effect.promise(() => lock`BEGIN`);
      yield* Effect.promise(
        () =>
          lock`SELECT ability FROM public.suco_cli_state WHERE ability=${key} FOR UPDATE`,
      );
      const error = yield* Effect.flip(increment(slot));
      expect(error.reason).toContain("may have succeeded");
      // The cancel request travels over a second connection. Keep holding the row
      // until Postgres confirms no other session is waiting for this transaction.
      yield* Effect.promise(
        () =>
          lock`SELECT pid FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`,
      ).pipe(
        Effect.repeat({
          until: (rows) => rows.length === 0,
          schedule: Schedule.spaced("20 millis"),
        }),
        Effect.timeout("2 seconds"),
      );
      yield* Effect.promise(() => lock`ROLLBACK`);
      yield* increment(slot);
      expect(yield* slot.read).toEqual(Option.some(2));
    }).pipe(Effect.scoped, Effect.runPromise),
  16000,
);

test.if(port > 0)(
  "Postgres shares concurrent changes and clears only one slot",
  () =>
    Effect.gen(function* () {
      const a = yield* states("shop");
      const b = yield* states("shop");
      const other = yield* states("other");
      const key = yield* Effect.sync(() => Bun.randomUUIDv7());
      const slot = a.slot(key, "project");
      yield* Effect.forEach(
        Array.from({ length: 16 }, (_, i) => i),
        (i) => increment(i % 2 ? slot : b.slot(key, "project")),
        { concurrency: 8 },
      );
      expect(yield* slot.read).toEqual(Option.some(16));
      expect(yield* other.slot(key, "project").read).toEqual(Option.none());
      expect(yield* a.slot(`${key}-other`, "project").read).toEqual(
        Option.none(),
      );
      yield* increment(a.slot(key, "user"));
      yield* slot.modify(() =>
        Effect.succeed([undefined, Option.none()] as const),
      );
      expect(yield* b.slot(key, "project").read).toEqual(Option.none());
      expect(yield* other.slot(key, "user").read).toEqual(Option.some(1));
    }).pipe(Effect.scoped, Effect.runPromise),
);

test.if(port > 0)(
  "Postgres does not replay a committed write after losing the reply",
  () =>
    Effect.gen(function* () {
      const replies: Array<string> = [];
      const proxy = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<ReturnType<typeof createServer>>((resolve) => {
              const server = createServer((client) => {
                const db = connect(port, "127.0.0.1");
                client.pipe(db);
                db.on("data", (chunk: Buffer) => {
                  if (chunk.includes("INSERT 0 1")) {
                    replies.push("insert");
                    client.destroy();
                    db.destroy();
                  } else {
                    client.write(chunk);
                  }
                });
              });
              server.listen(0, "127.0.0.1", () => resolve(server));
            }),
        ),
        (server) => Effect.sync(() => server.close()),
      );
      const address = proxy.address();
      if (!address || typeof address === "string") {
        return yield* Effect.die("Missing proxy port");
      }
      const key = yield* Effect.sync(() => Bun.randomUUIDv7());
      const writer = yield* states("shop", address.port);
      const error = yield* Effect.flip(increment(writer.slot(key, "project")));
      expect(error.reason).toContain("may have succeeded");
      expect(replies).toEqual(["insert"]);
      const reader = yield* states("shop");
      expect(yield* reader.slot(key, "project").read).toEqual(Option.some(1));
    }).pipe(Effect.scoped, Effect.runPromise),
);
