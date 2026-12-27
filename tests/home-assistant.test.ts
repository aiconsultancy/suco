import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerWebSocket } from "bun";
import { ConfigProvider, Effect, Fiber, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";
import { makeConnect } from "../abilities/home-assistant/_home-assistant/index.ts";
import { addFor } from "./fixtures/add.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const TOKEN = "a-long-lived-access-token";
const TIME = "2026-12-26T20:00:00.000000+00:00";

interface Entity {
  readonly entity_id: string;
  readonly state: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly last_changed: string;
  readonly last_updated: string;
}
const entity = (
  entity_id: string,
  state: string,
  attributes: Readonly<Record<string, unknown>> = {},
): Entity => ({
  entity_id,
  state,
  attributes,
  last_changed: TIME,
  last_updated: TIME,
});
const PLACE = {
  latitude: 52.37,
  longitude: 4.89,
  gps_accuracy: 7,
  source: "phone",
};
const Command = Schema.fromJsonString(
  Schema.StructWithRest(
    Schema.Struct({
      type: Schema.String,
      id: Schema.optionalKey(Schema.Int),
      access_token: Schema.optionalKey(Schema.String),
    }),
    [Schema.Record(Schema.String, Schema.Unknown)],
  ),
);
type Command = typeof Command.Type;

const lamp = { domain: ["light"] };
/**
 * The answers to the commands, in the form of the WebSocket API of Home Assistant 2026.12:
 * https://developers.home-assistant.io/docs/api/websocket.
 */
const ANSWERS = {
  get_config: {
    version: "2026.12.3",
    state: "RUNNING",
    recovery_mode: false,
    latitude: 1,
  },
  "config/area_registry/list": [
    { area_id: "kitchen", name: "Kitchen", aliases: [] },
    { area_id: "living_room", name: "Living Room", aliases: [] },
  ],
  "config/device_registry/list": [
    { id: "d1", area_id: "kitchen", name: "Lamp" },
    { id: "d2", area_id: null, name: "Hub" },
  ],
  "config/entity_registry/list_for_display": {
    entity_categories: { "0": "config" },
    entities: [
      { ei: "light.lamp", pl: "hue", lb: [], di: "d1" },
      { ei: "light.sofa", pl: "hue", lb: [], di: "d1", ai: "living_room" },
      { ei: "camera.door", pl: "demo", lb: [], di: "d2" },
    ],
  },
  "config_entries/get": [
    entry("sun", "loaded"),
    entry("met", "setup_in_progress"),
    entry("hue", "setup_retry", "Error connecting to the bridge"),
    { ...entry("zha", "not_loaded"), disabled_by: "user" },
  ],
  "repairs/list_issues": {
    issues: [
      issue("country_not_configured"),
      { ...issue("old_yaml"), ignored: true, dismissed_version: "2026.12.3" },
    ],
  },
  get_services: {
    light: {
      turn_on: { fields: { brightness_pct: {} }, target: { entity: [lamp] } },
      turn_off: { fields: {}, target: { entity: [lamp] } },
    },
    homeassistant: { turn_off: { fields: {}, target: {} } },
    automation: { reload: { fields: {} } },
    // These have entities in `fields`, or take none, but do something with some.
    scene: {
      apply: { fields: { entities: { required: true } } },
      turn_on: { fields: {}, target: { entity: [{ domain: ["scene"] }] } },
    },
    group: { set: { fields: { object_id: {}, add_entities: {} } } },
    recorder: {
      purge_entities: {
        fields: { entity_id: {}, domains: {}, entity_globs: {}, keep_days: {} },
      },
    },
    script: { movie: { fields: {} } },
    camera: { old: { fields: { entity_id: {} } } },
    weather: {
      get_forecasts: {
        fields: { type: { required: true } },
        target: { entity: [{ domain: ["weather"], supported_features: [1] }] },
        response: { optional: false },
      },
    },
  },
};
function entry(domain: string, state: string, reason: string | null = null) {
  return { domain, title: `My ${domain}`, state, reason, disabled_by: null };
}
function issue(issue_id: string) {
  return {
    domain: "homeassistant",
    issue_id,
    severity: "warning",
    created: TIME,
    ignored: false,
    translation_key: issue_id,
    translation_placeholders: { name: "x" },
  };
}

const world: {
  states: Array<Entity>;
  history: ReadonlyArray<{ s: string; lu: number }>;
  asked: Array<Command>;
  /** How long a device needs to tell its new state. */
  slow: number;
  problem: "" | "closes" | "forgets" | "odd" | "silent" | "strange";
  /** Commands that this version does not have. */
  unknown: ReadonlyArray<string>;
  /** Commands that the user of the token may not use. */
  denied: ReadonlyArray<string>;
  /** Of each connection, and the tokens that came. */
  paths: Array<string>;
  tokens: number;
  /** With this, it does not do the action. */
  refusal: { readonly code: string; readonly message: string } | undefined;
} = {
  states: [],
  history: [],
  asked: [],
  slow: 0,
  problem: "",
  refusal: undefined,
  unknown: [],
  denied: [],
  paths: [],
  tokens: 0,
};

const calls = () => world.asked.filter(({ type }) => type === "call_service");
const change = (id: string, next: Partial<Entity>) => {
  world.states = world.states.map((one) =>
    one.entity_id === id
      ? { ...one, ...next, last_updated: new Date().toISOString() }
      : one,
  );
};
const Call = Schema.Struct({
  domain: Schema.String,
  service: Schema.String,
  target: Schema.optionalKey(
    Schema.Struct({ entity_id: Schema.Array(Schema.String) }),
  ),
  return_response: Schema.optionalKey(Schema.Boolean),
});
/** As Home Assistant, it does nothing for an entity that it does not know, and says that all is well. */
const call = (command: Command) => {
  const { domain, service, target, return_response } =
    Schema.decodeUnknownSync(Call)(command);
  if (world.refusal !== undefined) {
    return { error: world.refusal };
  }
  if ((domain === "weather") !== (return_response ?? false)) {
    return { error: { code: "service_validation_error", message: "response" } };
  }
  for (const id of target?.entity_id ?? []) {
    const state = service.replace("turn_", "");
    const old = world.states.find((one) => one.entity_id === id);
    if (domain === "light" && (old?.state !== state || state === "on")) {
      void Bun.sleep(world.slow).then(() => {
        change(id, { state });
      });
    }
  }
  return {
    result: {
      context: {},
      ...(return_response && { response: { forecast: ["rainy"] } }),
    },
  };
};
const answer = (command: Command) => {
  if (world.unknown.includes(command.type)) {
    return { error: { code: "unknown_command", message: "Unknown command." } };
  }
  if (world.denied.includes(command.type)) {
    return { error: { code: "unauthorized", message: "Unauthorized" } };
  }
  switch (command.type) {
    case "get_states":
      return { result: world.states };
    case "history/history_during_period":
      return { result: { "sensor.warmth": world.history } };
    case "call_service":
      return call(command);
    default:
      return {
        result: Object.entries(ANSWERS).find(
          ([type]) => type === command.type,
        )?.[1],
      };
  }
};

type Socket = ServerWebSocket<{ isReady: boolean }>;
const reply = (socket: Socket, value: unknown) =>
  socket.send(JSON.stringify(value));
/** What nobody asked for, or is for another command. Home Assistant can send this at each time. */
const noise = (socket: Socket, id: number) => {
  reply(socket, { type: "event", id, event: { message: 1, error: "x" } });
  reply(socket, { type: "pong", id });
  reply(socket, { type: "result", id: id - 1, success: true, result: "old" });
};
const server = Bun.serve<{ isReady: boolean }>({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request, own) => {
    const { pathname } = new URL(request.url);
    world.paths.push(pathname);
    return pathname.endsWith("/api/websocket") &&
      own.upgrade(request, { data: { isReady: false } })
      ? undefined
      : new Response("Not found", { status: 404 });
  },
  websocket: {
    open: (socket) => {
      noise(socket, 1);
      if (world.problem === "silent") {
        // This is no reason to send a token.
        reply(socket, { type: "auth_ok" });
      } else {
        reply(socket, { type: "auth_required", ha_version: "2026.12.3" });
      }
    },
    message: async (socket, text) => {
      const command = Schema.decodeSync(Command)(String(text));
      if (command.type === "auth") {
        world.tokens += 1;
        noise(socket, 1);
        await Bun.sleep(20);
        if (command.access_token === TOKEN) {
          socket.data.isReady = true;
          reply(socket, { type: "auth_ok", ha_version: "2026.12.3" });
        } else {
          const message = `Invalid access token ${String(command.access_token)}`;
          reply(socket, { type: "auth_invalid", message });
          socket.close();
        }
        return;
      }
      const isCall = command.type === "call_service";
      const isDone = calls().length > 0;
      world.asked.push(command);
      if (world.problem === "strange") {
        socket.send("<h1>Bad gateway</h1>");
      } else if (
        !socket.data.isReady ||
        (world.problem === "closes" && isCall) ||
        (world.problem === "forgets" && isDone)
      ) {
        socket.close();
      } else {
        const given = answer(command);
        noise(socket, command.id ?? 0);
        reply(socket, {
          id: command.id,
          type: "result",
          success: !("error" in given),
          ...given,
          ...(world.problem === "odd" && isCall && { result: "odd" }),
        });
      }
    },
  },
});
const URL_OF_SERVER = `http://localhost:${String(server.port)}`;

const folder = mkdtempSync(join(tmpdir(), "suco-home-assistant-"));
beforeAll(() => {
  addFor(folder, "home-assistant");
});
beforeEach(() => {
  Object.assign(world, {
    states: [
      entity("weather.home", "sunny"),
      entity("light.sofa", "off", { friendly_name: "Sofa" }),
      entity("light.lamp", "on", { friendly_name: "Lamp", brightness: 80 }),
      entity("sensor.warmth", "21.5", {
        friendly_name: "Outside",
        unit_of_measurement: "°C",
        device_class: "temperature",
      }),
      entity("camera.door", "idle", {
        access_token: "key-of-the-camera",
        entity_picture: "/api/camera_proxy/camera.door?token=key-of-the-camera",
        brand: "Demo",
      }),
      entity("text.wifi", "hunter2", { mode: "password" }),
      entity("light.attic", "unavailable"),
      entity("update.core", "on", {
        installed_version: "2026.12.3",
        latest_version: "2027.1.0",
      }),
      entity("update.bulb", "off", { installed_version: "1" }),
      entity("person.ana", "not_home", { ...PLACE, user_id: "user-of-ana" }),
      entity("device_tracker.phone", "unavailable", PLACE),
      entity("zone.home", "1", { ...PLACE, radius: 100 }),
      // The app of a phone makes this one.
      entity("sensor.phone_geocoded_location", "Damrak 1", {
        Location: [52.37, 4.89],
      }),
      entity("sensor.renamed", "x", { location: [52.37, 4.89] }),
    ],
    history: [],
    asked: [],
    slow: 0,
    problem: "",
    refusal: undefined,
    unknown: [],
    denied: [],
    paths: [],
    tokens: 0,
  });
});
afterAll(async () => {
  rmSync(folder, { recursive: true, force: true });
  await server.stop(true);
});

const run = async (
  name: string,
  input: unknown,
  env: Readonly<Record<string, string>> = {},
) => {
  const child = Bun.spawn(
    [process.execPath, MAIN, "run", name, "--input", JSON.stringify(input)],
    {
      cwd: folder,
      env: {
        PATH: process.env["PATH"],
        HOME: folder,
        SUCO_DATA: "memory",
        HOME_ASSISTANT_URL: URL_OF_SERVER,
        HOME_ASSISTANT_TOKEN: TOKEN,
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const output: unknown = JSON.parse(exitCode === 0 ? stdout : stderr);
  return output;
};
const failure = (reason: string | RegExp) => ({
  error: {
    _tag: "HomeAssistantFailed",
    reason: expect.stringMatching(
      typeof reason === "string" ? RegExp.escape(reason) : reason,
    ),
  },
});

const find = (input: unknown) => run("find-home-assistant-entities", input);
const ids = (...all: ReadonlyArray<string>) => ({
  entities: all.map((id): unknown => expect.objectContaining({ id })),
  found: all.length,
  next: null,
  areasKnown: true,
});

test("entities are found by kind, area, state and words", async () => {
  expect(await find({ domain: "light" })).toEqual({
    entities: [
      {
        id: "light.attic",
        name: "light.attic",
        state: "unavailable",
        unit: null,
        class: null,
        area: null,
        since: TIME,
      },
      // The area of its device, and then one of its own.
      expect.objectContaining({ id: "light.lamp", area: "Kitchen" }),
      expect.objectContaining({ id: "light.sofa", area: "Living Room" }),
    ],
    found: 3,
    next: null,
    areasKnown: true,
  });
  expect(await find({ area: "kitchen" })).toEqual(ids("light.lamp"));
  expect(await find({ domain: "light", state: "ON" })).toEqual(
    ids("light.lamp"),
  );
  expect(await find({ words: "Temperature outside" })).toMatchObject({
    entities: [{ id: "sensor.warmth", state: "21.5", unit: "°C" }],
    found: 1,
  });
  expect(await find({ area: "attic" })).toMatchObject(
    failure("The areas are Kitchen, Living Room"),
  );
}, 60_000);

test("attributes come without keys, and no password comes at all", async () => {
  expect(await find({ words: "camera.door", attributes: true })).toMatchObject({
    entities: [{ attributes: { brand: "Demo" } }],
  });
  const all = JSON.stringify(await find({ attributes: true }));
  expect(all).toContain('"brightness":80');
  expect(all).not.toMatch(/key-of-the-camera|hunter2/u);
  expect(await find({ state: "hunter2" })).toEqual(ids());
}, 60_000);

test("where people are is only for who asks, and never on a map", async () => {
  const all = JSON.stringify([
    await find({ attributes: true }),
    await find({ words: "home" }),
    await find({ state: "not_home" }),
    await find({ domain: "sensor", attributes: true }),
    await run("check-home-assistant", {}),
  ]);
  expect(all).toContain("weather.home");
  expect(all).not.toMatch(
    /person|device_tracker|zone|geocoded|Damrak|52\.37|user-of/u,
  );
  for (const [domain, id, attributes] of [
    ["person", "person.ana", { source: "phone" }],
    ["Device_tracker", "device_tracker.phone", { source: "phone" }],
    ["zone", "zone.home", { source: "phone", radius: 100 }],
  ] as const) {
    expect(await find({ domain, attributes: true })).toMatchObject({
      entities: [{ id, attributes }],
      found: 1,
    });
    expect(
      JSON.stringify(await find({ domain, attributes: true })),
    ).not.toMatch(/52\.37|4\.89|gps|user-of/u);
  }
}, 60_000);

test("a version without some commands still tells the rest", async () => {
  for (const list of [
    "config/area_registry/list",
    "config/device_registry/list",
    "config/entity_registry/list_for_display",
  ]) {
    world.unknown = [list];
    expect(await find({ domain: "light", state: "on" })).toMatchObject({
      entities: [{ id: "light.lamp", state: "on", area: null }],
      found: 1,
      areasKnown: false,
    });
    // An empty list would say that nothing is there.
    expect(await find({ area: "kitchen" })).toMatchObject(
      failure("The areas are not known"),
    );
  }
  world.unknown = ["config_entries/get"];
  expect(await run("check-home-assistant", {})).toMatchObject({
    version: "2026.12.3",
    integrations: null,
    repairs: { found: 1 },
    unavailable: { found: 1 },
  });
  world.unknown = ["repairs/list_issues"];
  expect(await run("check-home-assistant", {})).toMatchObject({
    integrations: { found: 1 },
    repairs: null,
  });
  world.unknown = ["get_states"];
  expect(await find({})).toMatchObject(failure("Unknown command"));
  // Each other problem is an error, and no version without the command.
  world.unknown = [];
  world.denied = ["repairs/list_issues"];
  expect(await run("check-home-assistant", {})).toMatchObject(
    failure("Unauthorized"),
  );
}, 60_000);

test("a page has 100 entities, and next leads to the others", async () => {
  world.states = Array.from({ length: 150 }, (_, index) =>
    entity(`sensor.s${String(index + 100)}`, "1"),
  ).toReversed();
  const first = await find({});
  expect(first).toMatchObject({ found: 150, next: "sensor.s200" });
  const last = await find({ from: "sensor.s200" });
  expect(last).toMatchObject({ found: 150, next: null });
  const page = Schema.decodeUnknownSync(
    Schema.Struct({
      entities: Schema.Array(Schema.Struct({ id: Schema.String })),
    }),
  );
  const found = [...page(first).entities, ...page(last).entities];
  expect(found.map(({ id }) => id)).toEqual(
    world.states.map((one) => one.entity_id).toReversed(),
  );
}, 60_000);

const list = (...first: ReadonlyArray<unknown>) => ({
  first,
  found: first.length,
  more: false,
});
test("check-home-assistant says what is wrong, and not what the user ignores", async () => {
  expect(await run("check-home-assistant", {})).toEqual({
    version: "2026.12.3",
    state: "RUNNING",
    recovery_mode: false,
    integrations: list({
      domain: "hue",
      title: "My hue",
      state: "setup_retry",
      reason: "Error connecting to the bridge",
    }),
    unavailable: list("light.attic"),
    repairs: list({
      domain: "homeassistant",
      issue_id: "country_not_configured",
      severity: "warning",
      created: TIME,
      translation_placeholders: { name: "x" },
    }),
    updates: list({
      id: "update.core",
      name: "update.core",
      installed: "2026.12.3",
      latest: "2027.1.0",
    }),
  });
  world.states = Array.from({ length: 101 }, (_, index) => [
    entity(`sensor.s${String(index)}`, "unavailable"),
    entity(`update.s${String(index)}`, "on"),
  ]).flat();
  const cut = { first: { length: 100 }, found: 101, more: true };
  expect(await run("check-home-assistant", {})).toMatchObject({
    unavailable: cut,
    updates: cut,
  });
  world.states = world.states.slice(0, 200);
  const all = { first: { length: 100 }, found: 100, more: false };
  expect(await run("check-home-assistant", {})).toMatchObject({
    unavailable: all,
    updates: all,
  });
}, 60_000);

const history = (input: Readonly<Record<string, unknown>>) =>
  run("read-home-assistant-history", {
    entity: "sensor.warmth",
    from: "2026-12-26T20:00:00+01:00",
    ...input,
  });

test("the history has each change once, and its limits", async () => {
  world.history = [
    { s: "unavailable", lu: 1798311600 },
    { s: "20.5", lu: 1798311660.5 },
    { s: "20.5", lu: 1798311720 },
    { s: " ", lu: 1798311780 },
    { s: "3", lu: 1798311840 },
  ];
  expect(await history({ to: "2026-12-26T21:00:00Z" })).toEqual({
    id: "sensor.warmth",
    name: "Outside",
    unit: "°C",
    changes: [
      { at: "2026-12-26T19:00:00.000Z", state: "unavailable" },
      { at: "2026-12-26T19:01:00.500Z", state: "20.5" },
      { at: "2026-12-26T19:03:00.000Z", state: " " },
      { at: "2026-12-26T19:04:00.000Z", state: "3" },
    ],
    found: 4,
    more: false,
    lowest: 3,
    highest: 20.5,
  });
  expect(world.asked.at(-1)).toMatchObject({
    entity_ids: ["sensor.warmth"],
    start_time: "2026-12-26T19:00:00.000Z",
    end_time: "2026-12-26T21:00:00.000Z",
    significant_changes_only: false,
  });

  world.history = Array.from({ length: 1000 }, (_, index) => ({
    s: String(index),
    lu: 1798311600 + index,
  }));
  expect(await history({})).toMatchObject({
    changes: { length: 200, 199: { state: "999" } },
    found: 1000,
    more: true,
    lowest: 0,
  });
  expect(await history({ to: "2026-12-26T18:00:00Z" })).toMatchObject(
    failure("not before the end"),
  );
  expect(await history({ entity: "sensor.warm" })).toMatchObject(
    failure("no entity sensor.warm"),
  );

  // The digits of a password must not be there as a number.
  change("sensor.warmth", { attributes: { mode: "password" } });
  const hidden = JSON.stringify(await history({}));
  expect(hidden).toContain("a password");
  expect(hidden).not.toContain("999");
}, 60_000);

const act = (input: unknown, env?: Readonly<Record<string, string>>) =>
  run("run-home-assistant-action", input, env);

test("an action is for exact entities, and says what has changed", async () => {
  world.slow = 700;
  const off = {
    action: "light.turn_off",
    entities: ["light.lamp", "light.sofa"],
  };
  expect(await act(off)).toEqual({
    entities: [
      {
        id: "light.lamp",
        name: "Lamp",
        before: "on",
        after: "off",
        changed: true,
      },
      {
        id: "light.sofa",
        name: "Sofa",
        before: "off",
        after: "off",
        changed: false,
      },
    ],
  });
  expect(calls()).toEqual([
    expect.objectContaining({
      domain: "light",
      service: "turn_off",
      service_data: {},
      target: { entity_id: ["light.lamp", "light.sofa"] },
    }),
  ]);
  expect(await act(off)).toMatchObject({
    entities: [{ changed: false }, { changed: false }],
  });

  world.slow = 0;
  const on = { action: "light.turn_on", entities: ["light.lamp"] };
  await act(on);
  // The state stays the same, but its brightness does not.
  expect(await act({ ...on, data: { brightness_pct: 40 } })).toMatchObject({
    entities: [{ before: "on", after: "on", changed: true }],
  });
  expect(calls().at(-1)).toMatchObject({
    service_data: { brightness_pct: 40 },
  });
}, 60_000);

test("an action without entities works, and so does one with an answer", async () => {
  expect(await act({ action: "automation.reload" })).toEqual({ entities: [] });
  expect(calls()[0]).not.toHaveProperty("target");
  expect(
    await act({ action: "weather.get_forecasts", entities: ["weather.home"] }),
  ).toMatchObject({ response: { forecast: ["rainy"] } });
}, 60_000);

test("nothing is done if it is not clear what to do", async () => {
  const members = { entity_id: ["light.lamp", "light.sofa"] };
  world.states.push(
    entity("group.all", "on", members),
    entity("group.empty", "unknown", { entity_id: [] }),
    // A group can also have the domain of what is in it.
    entity("light.downstairs", "on", members),
    entity("scene.movie", TIME, members),
  );
  const light = { action: "light.turn_on", entities: ["light.lamp"] };
  const off = { action: "homeassistant.turn_off" };
  const purge = { action: "recorder.purge_entities", entities: ["light.lamp"] };
  const inIt = "you can give what is in it: light.lamp, light.sofa";
  for (const [input, reason] of [
    [
      { ...light, entities: ["light.lamp", "light.lam"] },
      "no entity light.lam",
    ],
    [{ ...light, entities: ["all"] }, "no entity all"],
    [{ ...light, entities: ["camera.door"] }, "but only for light"],
    [{ ...light, entities: ["light.lamp", "group.all"] }, inIt],
    [{ ...off, entities: ["group.all"] }, inIt],
    [{ ...light, entities: ["light.downstairs"] }, inIt],
    [
      { ...off, entities: ["group.empty"] },
      "group group.empty, but you can give what is in it: nothing",
    ],
    [{ action: "light.turn_on" }, "light.turn_on needs `entities`"],
    [off, "needs `entities`"],
    [{ action: "camera.old" }, "needs `entities`"],
    [{ ...light, action: "light.toggle" }, "turn_on, turn_off, but no light."],
    [{ ...light, action: "light.turn_on.x" }, "but no light.turn_on.x"],
    [{ ...light, action: "lihgt.turn_on" }, "light, homeassistant, automation"],
    [{ ...light, action: "script.movie" }, "takes no `entities`"],
    [{ ...light, action: "automation.reload" }, "takes no `entities`"],
    ...["area", "entity", "device", "floor", "label"].flatMap((name) =>
      [`${name}_id`, `${name}_ids`].map(
        (key) => [{ ...light, data: { [key]: "x" } }, "in `data`"] as const,
      ),
    ),
    // With one entity in the input, these delete the history of all.
    [{ ...purge, data: { entity_globs: "*" } }, "in `data`"],
    [{ ...purge, data: { domains: ["light"] } }, "in `data`"],
    [
      { action: "scene.apply", data: { entities: { "light.lamp": "on" } } },
      "in `data`",
    ],
    [
      { action: "group.set", data: { add_entities: ["light.lamp"] } },
      "in `data`",
    ],
  ] as const) {
    expect(await act(input)).toMatchObject(failure(reason));
  }
  expect(calls()).toEqual([]);

  for (const input of [
    { action: "scene.turn_on", entities: ["scene.movie"] },
    { action: "script.movie", data: { title: "x" } },
    { action: "camera.old", entities: ["camera.door"] },
    { ...purge, data: { keep_days: 1 } },
  ]) {
    expect(await act(input)).toHaveProperty("entities");
  }
  expect(calls()).toHaveLength(4);
  const { stdout } = Bun.spawnSync(
    [process.execPath, MAIN, "show", "run-home-assistant-action"],
    { cwd: folder, env: { HOME: folder, SUCO_DATA: "memory" } },
  );
  expect(String(stdout)).toContain(
    "A script, a scene or an automation can also change other things",
  );
}, 60_000);

test("an error says if something can have happened, and has no token", async () => {
  const one = { action: "light.turn_on", entities: ["light.lamp"] };
  const two = { ...one, entities: ["light.lamp", "light.sofa"] };
  const uncertain = (reason: string) => ({
    error: {
      _tag: "ActionUncertain",
      reason: expect.stringContaining(reason),
    },
  });
  const refuse = (code: string) => {
    world.refusal = { code, message: `No: ${TOKEN}` };
  };
  refuse("invalid_format");
  expect(await act(two)).toMatchObject(failure("No: <redacted>"));
  // The first light can be on before the second one is refused.
  refuse("service_validation_error");
  expect(await act(one)).toMatchObject(failure("No: <redacted>"));
  expect(await act(two)).toMatchObject(uncertain("No: <redacted>"));
  refuse("home_assistant_error");
  expect(await act(one)).toMatchObject(uncertain("No: <redacted>"));

  // The first steps of a script can be done before one is not valid.
  const script = { action: "script.movie" };
  for (const code of ["invalid_format", "service_validation_error"]) {
    refuse(code);
    expect(await act(script)).toMatchObject(uncertain("No: <redacted>"));
  }

  // Its user is no administrator. Home Assistant looks at that first.
  world.refusal = { code: "home_assistant_error", message: "Unauthorized" };
  expect(await act(two)).toMatchObject(failure("Unauthorized"));

  world.refusal = undefined;
  world.problem = "closes";
  expect(await act(one)).toMatchObject(uncertain("connection was closed"));
  world.asked = [];
  world.problem = "forgets";
  expect(await act(one)).toMatchObject(uncertain("It is done, but"));
  world.problem = "strange";
  expect(await act(one)).toMatchObject(
    failure("is not that of a Home Assistant"),
  );
  world.problem = "odd";
  expect(await act(one)).toMatchObject(uncertain("another answer than usual"));
  world.problem = "";
  expect(
    await act(one, { HOME_ASSISTANT_TOKEN: "another-token" }),
  ).toMatchObject(failure("Invalid access token <redacted>"));
}, 60_000);

test("no redirect is followed", async () => {
  const other = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.redirect(`${URL_OF_SERVER}/api/websocket`),
  });
  const HOME_ASSISTANT_URL = `http://localhost:${String(other.port)}`;
  expect(
    await run("check-home-assistant", {}, { HOME_ASSISTANT_URL }),
  ).toMatchObject(failure("302"));
  await other.stop(true);
}, 60_000);

test("the address is a setting, and can have a path", async () => {
  for (const [url, reason] of [
    ["", "Set HOME_ASSISTANT_URL"],
    ["ftp://localhost", "Set HOME_ASSISTANT_URL"],
    ["localhost:8123", "Set HOME_ASSISTANT_URL"],
    // It is the right computer, but it has no certificate.
    [URL_OF_SERVER.replace("http", "https"), "wss://localhost"],
  ] as const) {
    expect(
      await run("check-home-assistant", {}, { HOME_ASSISTANT_URL: url }),
    ).toMatchObject(failure(reason));
  }
  expect(world.paths).toEqual([]);
  for (const end of ["", "/", "/ha", "/ha//"]) {
    const HOME_ASSISTANT_URL = `${URL_OF_SERVER}${end}`;
    expect(
      await run("check-home-assistant", {}, { HOME_ASSISTANT_URL }),
    ).toMatchObject({ version: "2026.12.3" });
  }
  expect(world.paths).toEqual([
    "/api/websocket",
    "/api/websocket",
    "/ha/api/websocket",
    "/ha/api/websocket",
  ]);
}, 60_000);

test("without a question for the token, it does not go out, and nobody waits for ever", () => {
  world.problem = "silent";
  return Effect.runPromise(
    Effect.gen(function* () {
      const connect = yield* makeConnect;
      const waiting = yield* connect(Redacted.make(TOKEN)).pipe(
        Effect.flip,
        Effect.forkChild,
      );
      // It has the time to send a token to who did not ask for it.
      yield* Effect.promise(() => Bun.sleep(100));
      yield* TestClock.adjust("1 minute");
      expect(yield* Fiber.join(waiting)).toMatchObject({
        reason: "Home Assistant did not answer in a minute",
      });
      expect(world.tokens).toBe(0);
    }).pipe(
      Effect.scoped,
      Effect.provide([
        TestClock.layer(),
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: { HOME_ASSISTANT_URL: URL_OF_SERVER },
          }),
        ),
      ]),
    ),
  );
});
