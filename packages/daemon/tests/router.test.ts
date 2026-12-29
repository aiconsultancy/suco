import { expect, test } from "bun:test";
import { Effect, Exit, Schema } from "effect";
import { Ability } from "suco";
import { EventService } from "suco/services";
import {
  compileTrigger,
  compileTriggers,
  DaemonRouteInvalid,
  mapTriggerInput,
  matchesEvent,
  selectTriggers,
} from "../src/internal/router.ts";
import type { DaemonConfig, TriggerConfig } from "../src/schemas.ts";

const QueueService = EventService("mq", {
  description: "Test message queue service",
  config: { queue: Schema.String },
  events: {
    message: {
      body: Schema.String,
      meta: Schema.Struct({
        routingKey: Schema.String,
        priority: Schema.optionalKey(Schema.Int),
      }),
    },
  },
});

const SafeAbility = Ability("process-message", {
  description: "Reads a message",
  effect: "reads",
  input: {
    payload: Schema.String,
    literal: Schema.optionalKey(Schema.String),
    count: Schema.optionalKey(Schema.Int),
  },
  output: { ok: Schema.Boolean },
});

const StructuredAbility = Ability("process-structured", {
  description: "Handles nested structured input",
  effect: "reads",
  input: {
    payload: Schema.String,
    meta: Schema.Struct({
      key: Schema.String,
      retries: Schema.Int,
      tags: Schema.Array(Schema.String).pipe(Schema.optionalKey),
    }),
  },
  output: { ok: Schema.Boolean },
});

const DestructiveAbility = Ability("purge-queue", {
  description: "Deletes messages",
  effect: "destroys",
  input: { reason: Schema.String },
  output: { ok: Schema.Boolean },
});

test("compileTrigger succeeds for valid service, event, match, mapping, and safe target", () =>
  Effect.gen(function* () {
    const trigger: TriggerConfig = {
      service: "orders-mq",
      event: "message",
      match: { "meta.routingKey": "order.created" },
      target: "process-message",
      input: {
        payload: "$event.body",
        literal: "$$event.body",
        count: 2,
      },
    };
    const compiled = yield* compileTrigger(
      "on-order",
      trigger,
      QueueService.contract,
      SafeAbility.contract,
    );
    expect(compiled.name).toBe("on-order");
    expect(compiled.serviceType).toBe("mq");
    expect(compiled.target.name).toBe("process-message");
  }).pipe(Effect.runPromise));

test("compileTrigger rejects unknown service, event, target, match field, and mapping ref", () =>
  Effect.gen(function* () {
    const noServiceExit = yield* Effect.exit(
      compileTrigger(
        "no-svc",
        {
          service: "orders-mq",
          event: "message",
          target: "process-message",
        },
        undefined,
        SafeAbility.contract,
      ),
    );
    expect(Exit.isFailure(noServiceExit)).toBe(true);
    if (Exit.isFailure(noServiceExit)) {
      const reason = noServiceExit.cause.reasons[0];
      expect(reason?._tag).toBe("Fail");
      if (reason?._tag === "Fail") {
        expect(reason.error.problems[0]).toContain("unknown service instance");
      }
    }

    const noEventExit = yield* Effect.exit(
      compileTrigger(
        "no-evt",
        {
          service: "orders-mq",
          event: "missing-event",
          target: "process-message",
        },
        QueueService.contract,
        SafeAbility.contract,
      ),
    );
    expect(Exit.isFailure(noEventExit)).toBe(true);
    if (Exit.isFailure(noEventExit)) {
      const reason = noEventExit.cause.reasons[0];
      expect(reason?._tag).toBe("Fail");
      if (reason?._tag === "Fail") {
        expect(reason.error.problems[0]).toContain(
          'does not declare event "missing-event"',
        );
      }
    }

    const badTrigger: TriggerConfig = {
      service: "orders-mq",
      event: "message",
      match: {
        missingTop: "a",
        "meta.unknown": "x",
        "__proto__.polluted": "y",
      },
      target: "missing",
      input: {
        emptyRef: "$event.",
        payload: "$event.nope",
        nested: { deep: "$event.meta.nope" },
      },
    };
    const exit = yield* Effect.exit(
      compileTrigger("bad", badTrigger, QueueService.contract, undefined),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const reason = exit.cause.reasons[0];
      expect(reason?._tag).toBe("Fail");
      if (reason?._tag === "Fail") {
        expect(reason.error).toBeInstanceOf(DaemonRouteInvalid);
        const text = reason.error.problems.join("\n");
        expect(text).toContain('unknown target ability "missing"');
        expect(text).toContain("match.missingTop");
        expect(text).toContain("meta.unknown");
        expect(text).toContain("__proto__");
        expect(text).toContain("input.emptyRef");
        expect(text).toContain("nope");
      }
    }
  }).pipe(Effect.runPromise));

test("compileTrigger enforces allowDestroys: true for destructive targets", () =>
  Effect.gen(function* () {
    const base: TriggerConfig = {
      service: "orders-mq",
      event: "message",
      target: "purge-queue",
      input: { reason: "cleanup" },
    };
    const denied = yield* Effect.exit(
      compileTrigger(
        "purge",
        base,
        QueueService.contract,
        DestructiveAbility.contract,
      ),
    );
    expect(Exit.isFailure(denied)).toBe(true);
    if (Exit.isFailure(denied)) {
      const reason = denied.cause.reasons[0];
      expect(reason?._tag).toBe("Fail");
      if (reason?._tag === "Fail") {
        expect(reason.error.problems[0]).toContain("allowDestroys: true");
      }
    }
    const allowed = yield* compileTrigger(
      "purge",
      { ...base, allowDestroys: true },
      QueueService.contract,
      DestructiveAbility.contract,
    );
    expect(allowed.target.effect).toBe("destroys");
  }).pipe(Effect.runPromise));

test("matchesEvent performs exact equality checks and ignores prototype keys", () =>
  Effect.gen(function* () {
    const trigger: TriggerConfig = {
      service: "orders-mq",
      event: "message",
      match: { "meta.routingKey": "order.created", "meta.priority": 1 },
      target: "process-message",
    };
    expect(
      matchesEvent(trigger, {
        body: "line1\nline2",
        meta: { routingKey: "order.created", priority: 1 },
      }),
    ).toBe(true);
    expect(
      matchesEvent(trigger, {
        body: "line1\nline2",
        meta: { routingKey: "order.created", priority: 2 },
      }),
    ).toBe(false);
    expect(
      matchesEvent(trigger, {
        body: "line1\nline2",
        meta: { routingKey: "order.deleted", priority: 1 },
      }),
    ).toBe(false);
    expect(
      matchesEvent(
        {
          service: "orders-mq",
          event: "message",
          match: { "__proto__.toString": "x" },
          target: "process-message",
        },
        { body: "ok", meta: { routingKey: "order.created" } },
      ),
    ).toBe(false);
  }).pipe(Effect.runPromise));

test("mapTriggerInput preserves multiline payloads, unescapes $$event., and fails missing fields", () =>
  Effect.gen(function* () {
    const multiline = "order=1\norder=2\n$event.body";
    const trigger: TriggerConfig = {
      service: "orders-mq",
      event: "message",
      target: "process-message",
      input: {
        payload: "$event.body",
        literal: "$$event.body",
        key: "$event.meta.routingKey",
        nested: { tags: ["fixed", "$event.meta.routingKey"] },
      },
    };
    const mapped = yield* mapTriggerInput("on-order", trigger, {
      body: multiline,
      meta: { routingKey: "order.created" },
    });
    expect(mapped).toEqual({
      payload: multiline,
      literal: "$event.body",
      key: "order.created",
      nested: { tags: ["fixed", "order.created"] },
    });

    const missingExit = yield* Effect.exit(
      mapTriggerInput(
        "on-order",
        {
          service: "orders-mq",
          event: "message",
          target: "process-message",
          input: { payload: "$event.meta.priority" },
        },
        { body: "hi", meta: { routingKey: "order.created" } },
      ),
    );
    expect(Exit.isFailure(missingExit)).toBe(true);
  }).pipe(Effect.runPromise));

test("selectTriggers routes one event to multiple matching triggers and ignores non-matches", () =>
  Effect.gen(function* () {
    const config: DaemonConfig = {
      services: {
        "orders-mq": { service: "mq", config: { queue: "orders" } },
      },
      triggers: {
        first: {
          service: "orders-mq",
          event: "message",
          match: { "meta.routingKey": "order.created" },
          target: "process-message",
          input: { payload: "$event.body" },
        },
        second: {
          service: "orders-mq",
          event: "message",
          target: "process-message",
          input: { payload: "$event.body" },
        },
        other: {
          service: "orders-mq",
          event: "message",
          match: { "meta.routingKey": "order.deleted" },
          target: "process-message",
          input: { payload: "$event.body" },
        },
      },
    };
    const compiled = yield* compileTriggers(
      config,
      () => QueueService.contract,
      () => SafeAbility.contract,
    );
    const matched = selectTriggers(compiled, "orders-mq", "message", {
      body: "payload",
      meta: { routingKey: "order.created" },
    });
    expect(matched.map((t) => t.name)).toEqual(["first", "second"]);
    const none = selectTriggers(compiled, "other-mq", "message", {
      body: "payload",
      meta: { routingKey: "order.created" },
    });
    expect(none).toEqual([]);
  }).pipe(Effect.runPromise));

test("compileTrigger rejects missing required fields, unknown input keys, and invalid static values including mixed inputs", () =>
  Effect.gen(function* () {
    const collectProblems = (
      name: string,
      trigger: TriggerConfig,
      target: typeof SafeAbility.contract | typeof StructuredAbility.contract,
    ) =>
      compileTrigger(name, trigger, QueueService.contract, target).pipe(
        Effect.flip,
        Effect.map((error) => error.problems.join("\n")),
      );

    // Missing required field when input is omitted.
    expect(
      yield* collectProblems(
        "omitted",
        {
          service: "orders-mq",
          event: "message",
          target: "process-message",
        },
        SafeAbility.contract,
      ),
    ).toContain("payload");

    // Unknown input key alongside dynamic event ref.
    const extraProblems = yield* collectProblems(
      "extra-key",
      {
        service: "orders-mq",
        event: "message",
        target: "process-message",
        input: {
          payload: "$event.body",
          unknownKey: "oops",
        },
      },
      SafeAbility.contract,
    );
    expect(extraProblems).toContain('unknown input key "unknownKey"');

    // Invalid static constant alongside dynamic event ref.
    const badConstProblems = yield* collectProblems(
      "bad-const",
      {
        service: "orders-mq",
        event: "message",
        target: "process-message",
        input: {
          payload: "$event.body",
          count: "not-an-int",
        },
      },
      SafeAbility.contract,
    );
    expect(badConstProblems).toContain("input.count");

    // Missing required field alongside another valid dynamic ref.
    const missingWithRef = yield* collectProblems(
      "missing-with-ref",
      {
        service: "orders-mq",
        event: "message",
        target: "process-message",
        input: {
          literal: "$event.body",
        },
      },
      SafeAbility.contract,
    );
    expect(missingWithRef).toContain('missing required input field "payload"');

    // Escaped $$event. constant must satisfy target schema.
    const badEscaped = yield* collectProblems(
      "bad-escaped",
      {
        service: "orders-mq",
        event: "message",
        target: "process-message",
        input: {
          payload: "$$event.body",
          count: "$$event.body",
        },
      },
      SafeAbility.contract,
    );
    expect(badEscaped).toContain('["count"]');

    // Nested mixed dynamic/static object validates keys, required fields, and static items.
    const nestedProblems = yield* collectProblems(
      "nested-mixed",
      {
        service: "orders-mq",
        event: "message",
        target: "process-structured",
        input: {
          payload: "$event.body",
          meta: {
            key: "$event.meta.routingKey",
            retries: "three",
            extra: true,
            tags: ["ok", 42],
          },
        },
      },
      StructuredAbility.contract,
    );
    expect(nestedProblems).toContain("input.meta.retries");
    expect(nestedProblems).toContain('unknown input key "extra"');
    expect(nestedProblems).toContain("input.meta.tags");

    // Valid nested mixed dynamic/static object succeeds.
    const validNested = yield* compileTrigger(
      "nested-valid",
      {
        service: "orders-mq",
        event: "message",
        target: "process-structured",
        input: {
          payload: "$event.body",
          meta: {
            key: "$event.meta.routingKey",
            retries: 3,
            tags: ["fixed", "$event.meta.routingKey"],
          },
        },
      },
      QueueService.contract,
      StructuredAbility.contract,
    );
    expect(validNested.name).toBe("nested-valid");
  }).pipe(Effect.runPromise));
