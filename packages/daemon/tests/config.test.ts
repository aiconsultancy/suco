import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import { ConfigProvider, Effect, Exit, Layer } from "effect";
import {
  canonicalJson,
  DaemonConfigInvalid,
  formatOfPath,
  parseDaemonConfig,
} from "../src/internal/config.ts";
import {
  DaemonPathInvalid,
  resolveDaemonPaths,
  resolveServiceEntry,
  resolveSocketPath,
} from "../src/internal/paths.ts";

const provideEnv = (env: Readonly<Record<string, string>>) =>
  ConfigProvider.layer(ConfigProvider.fromUnknown(env));

test("parseDaemonConfig accepts strict YAML with named services and triggers", () =>
  Effect.gen(function* () {
    const config = yield* parseDaemonConfig(
      `
services:
  scheduler:
    service: cron
    config:
      schedules:
        hourly:
          cron: "0 * * * *"
triggers:
  run-report:
    service: scheduler
    event: tick
    match:
      schedule: hourly
    target: my-report
    input:
      when: "$event.scheduledAt"
      static: true
    overlap: allow
`,
      "yaml",
    );
    expect(config.services?.["scheduler"]?.service).toBe("cron");
    expect(config.triggers?.["run-report"]?.target).toBe("my-report");
    expect(config.triggers?.["run-report"]?.overlap).toBe("allow");
  }).pipe(Effect.runPromise));

test("parseDaemonConfig accepts JSONC with comments and trailing commas", () =>
  Effect.gen(function* () {
    const config = yield* parseDaemonConfig(
      `{
  // Named service instance
  "services": {
    "mq": {
      "service": "rabbitmq",
      "config": { "queue": "orders", },
    },
  },
  "triggers": {
    "process-order": {
      "service": "mq",
      "event": "message",
      "target": "orders/process-order",
      "input": { "payload": "$event.body", },
    },
  },
}`,
      "jsonc",
    );
    expect(config.services?.["mq"]?.service).toBe("rabbitmq");
    expect(config.triggers?.["process-order"]?.target).toBe(
      "orders/process-order",
    );
  }).pipe(Effect.runPromise));

test("parseDaemonConfig rejects excess properties", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      parseDaemonConfig(
        `
services:
  scheduler:
    service: cron
    extra: 1
unknownTop: true
`,
        "yaml",
      ),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const error = exit.cause.reasons[0];
      expect(error?._tag).toBe("Fail");
      if (error?._tag === "Fail") {
        expect(error.error).toBeInstanceOf(DaemonConfigInvalid);
        expect(
          error.error.problems.some((p) => p.includes("unknown property")),
        ).toBe(true);
      }
    }
  }).pipe(Effect.runPromise));

test("parseDaemonConfig rejects triggers referencing unknown services or relative projects", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      parseDaemonConfig(
        `
services:
  scheduler:
    service: cron
triggers:
  bad-ref:
    service: missing
    event: tick
    target: report
    project: relative/path
`,
        "yaml",
      ),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const error = exit.cause.reasons[0];
      expect(error?._tag).toBe("Fail");
      if (error?._tag === "Fail") {
        expect(
          error.error.problems.some((p) =>
            p.includes('unknown service instance "missing"'),
          ),
        ).toBe(true);
        expect(
          error.error.problems.some((p) =>
            p.includes("expected an absolute path"),
          ),
        ).toBe(true);
      }
    }
  }).pipe(Effect.runPromise));

test("formatOfPath infers yaml and jsonc and rejects unsupported extensions", () =>
  Effect.gen(function* () {
    expect(yield* formatOfPath("/tmp/daemon.yaml")).toBe("yaml");
    expect(yield* formatOfPath("/tmp/daemon.yml")).toBe("yaml");
    expect(yield* formatOfPath("/tmp/daemon.jsonc")).toBe("jsonc");
    expect(yield* formatOfPath("/tmp/daemon.json")).toBe("jsonc");
    const exit = yield* Effect.exit(formatOfPath("/tmp/daemon.toml"));
    expect(Exit.isFailure(exit)).toBe(true);
  }).pipe(Effect.runPromise));

test("canonicalJson produces identical output regardless of key order", () =>
  Effect.gen(function* () {
    const left = yield* canonicalJson({ b: 1, a: { y: 2, x: 3 } });
    const right = yield* canonicalJson({ a: { x: 3, y: 2 }, b: 1 });
    expect(left).toBe(right);
  }).pipe(Effect.runPromise));

test("resolveDaemonPaths honors absolute XDG_CONFIG_HOME and keeps servicesDir unchanged on override", () =>
  Effect.gen(function* () {
    const paths = yield* resolveDaemonPaths("/custom/my-daemon.jsonc");
    expect(paths.configDir).toBe("/xdg/config/suco");
    expect(paths.configPath).toBe("/custom/my-daemon.jsonc");
    expect(paths.servicesDir).toBe("/xdg/config/suco/services");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        BunServices.layer,
        provideEnv({
          XDG_CONFIG_HOME: "/xdg/config",
          HOME: "/home/alice",
        }),
      ),
    ),
    Effect.runPromise,
  ));

test("resolveDaemonPaths falls back to ~/.config/suco when XDG_CONFIG_HOME is relative or unset", () =>
  Effect.gen(function* () {
    const paths = yield* resolveDaemonPaths();
    expect(paths.configDir).toBe("/home/alice/.config/suco");
    expect(paths.configPath).toBe("/home/alice/.config/suco/daemon.yaml");
    expect(paths.servicesDir).toBe("/home/alice/.config/suco/services");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        BunServices.layer,
        provideEnv({
          XDG_CONFIG_HOME: "relative/config",
          HOME: "/home/alice",
        }),
      ),
    ),
    Effect.runPromise,
  ));

test("resolveSocketPath rejects paths exceeding the Unix sun_path byte limit", () =>
  Effect.gen(function* () {
    const ok = yield* resolveSocketPath("/tmp/suco-state");
    expect(ok).toBe("/tmp/suco-state/daemon.sock");
    const longDir = `/${"a".repeat(120)}`;
    const exit = yield* Effect.exit(resolveSocketPath(longDir));
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const error = exit.cause.reasons[0];
      expect(error?._tag).toBe("Fail");
      if (error?._tag === "Fail") {
        expect(error.error).toBeInstanceOf(DaemonPathInvalid);
      }
    }
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise));

test("resolveServiceEntry rejects built-in cron and invalid names", () =>
  Effect.gen(function* () {
    const entry = yield* resolveServiceEntry("/xdg/suco/services", "rabbitmq");
    expect(entry).toBe("/xdg/suco/services/rabbitmq/service.ts");
    const cronExit = yield* Effect.exit(
      resolveServiceEntry("/xdg/suco/services", "cron"),
    );
    expect(Exit.isFailure(cronExit)).toBe(true);
    const badExit = yield* Effect.exit(
      resolveServiceEntry("/xdg/suco/services", "../escape"),
    );
    expect(Exit.isFailure(badExit)).toBe(true);
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise));
