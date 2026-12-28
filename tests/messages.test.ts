import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Option, Schema } from "effect";
import { addFor } from "./fixtures/add.ts";
import { asProgram, here, runAbility } from "./fixtures/run.ts";

const TELEGRAM_TOKEN = "123456:SECRET-telegram-token";
const DISCORD_SECRET = "discord-webhook-secret-value";
const NTFY_TOKEN = "ntfy-secret-token-value";

interface Seen {
  readonly place: string;
  readonly method: string;
  readonly url: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

let folder = "";
let origin = "";
let server: ReturnType<typeof Bun.serve> | undefined;
let seen: Seen[] = [];
let traces: string[] = [];
let answer: (request: Request) => Response | Promise<Response> = () =>
  new Response("no answer", { status: 500 });

const reply = (value: unknown, status = 200, headers = {}) =>
  Response.json(value, { status, headers });

const placeOf = (path: string) => {
  if (path.startsWith("/bot")) {
    return "telegram";
  }
  if (path.startsWith("/api/webhooks/")) {
    return "discord";
  }
  return path.startsWith("/ntfy") ? "ntfy" : "other";
};

/** Read the recorded request, and give the answer that a test asks for. */
const handle = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const copy = request.clone();
  const text = await request.text();
  if (url.pathname === "/v1/traces") {
    traces.push(text);
    return Response.json({});
  }
  const body: unknown = text === "" ? undefined : JSON.parse(text);
  const place = placeOf(url.pathname);
  seen.push({
    place,
    method: request.method,
    url: request.url,
    authorization: request.headers.get("authorization"),
    body,
  });
  return answer(copy);
};

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "suco-messages-"));
  addFor(folder, "messages");
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handle });
  origin = server.url.origin;
});
afterAll(async () => {
  await server?.stop(true);
  rmSync(folder, { recursive: true, force: true });
});
beforeEach(() => {
  seen = [];
  traces = [];
});

const run = async (
  ability: string,
  input: unknown,
  env: Readonly<Record<string, string>> = {},
  suco = here,
) => {
  const { output, exitCode } = await runAbility(
    ability,
    input,
    { folder, env },
    suco,
  );
  return { output, exitCode };
};

const Show = Schema.Struct({
  input: Schema.Struct({
    properties: Schema.Record(
      Schema.String,
      Schema.Struct({ description: Schema.optionalKey(Schema.String) }),
    ),
  }),
});
const decodeShow = Schema.decodeUnknownSync(Schema.fromJsonString(Show));

const show = async (ability: string) => {
  const { stdout, stderr, exitCode } = await here(["show", ability], {
    folder,
  });
  expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
  return decodeShow(stdout).input.properties;
};

const TelegramBody = Schema.Struct({
  chat_id: Schema.String,
  text: Schema.String,
});
const DiscordBody = Schema.Struct({
  content: Schema.String,
  allowed_mentions: Schema.Struct({ parse: Schema.Array(Schema.String) }),
});
const NtfyBody = Schema.Struct({
  topic: Schema.String,
  message: Schema.String,
  title: Schema.optionalKey(Schema.String),
  priority: Schema.optionalKey(Schema.Number),
  tags: Schema.Array(Schema.String).pipe(Schema.optionalKey),
});

const decodeTelegram = Schema.decodeUnknownSync(TelegramBody);
const decodeDiscord = Schema.decodeUnknownSync(DiscordBody);
const decodeNtfy = Schema.decodeUnknownSync(NtfyBody);

interface Recorded {
  readonly body: unknown;
  readonly url: string;
  readonly authorization: string | null;
}

const onlySeen = (place: string): Recorded => {
  expect(seen).toHaveLength(1);
  const [one] = seen;
  if (one === undefined || one.place !== place) {
    throw new Error(`No ${place} request in ${JSON.stringify(seen)}`);
  }
  return one;
};

const Failure = Schema.Struct({
  error: Schema.Struct({
    _tag: Schema.String,
    reason: Schema.optionalKey(Schema.String),
    secret: Schema.optionalKey(Schema.String),
    isSet: Schema.optionalKey(Schema.Boolean),
    waitSeconds: Schema.optionalKey(Schema.Number),
  }),
});
const decodeFailure = Schema.decodeUnknownOption(Failure);

const errorOf = (output: unknown) => {
  const decoded = decodeFailure(output);
  return Option.isSome(decoded) ? decoded.value.error : undefined;
};

test("send-telegram-message sends plain text once and refusals send nothing", async () => {
  answer = async (request) => {
    const url = new URL(request.url);
    const token = url.pathname.split("/")[1]?.slice(3);
    const body = decodeTelegram(await request.json());
    if (token !== TELEGRAM_TOKEN) {
      return reply(
        { ok: false, error_code: 401, description: "Unauthorized" },
        401,
      );
    }
    if (body.chat_id === "rate") {
      return reply(
        {
          ok: false,
          error_code: 429,
          description: "Too Many Requests: retry after 17",
          parameters: { retry_after: 17 },
        },
        429,
      );
    }
    if (body.chat_id === "broken") {
      return reply(
        {
          ok: false,
          error_code: 500,
          description: `Failed at ${request.url} with ${token ?? ""}`,
        },
        500,
      );
    }
    if (body.chat_id === "redirect") {
      return new Response(null, {
        status: 302,
        headers: { Location: `${origin}/elsewhere` },
      });
    }
    if (body.chat_id === "proxy") {
      return new Response("<html>a proxy</html>", { status: 200 });
    }
    if (body.chat_id === "soft-fail") {
      return reply({
        ok: false,
        error_code: 400,
        description: "Bad Request: chat not found",
      });
    }
    if (body.chat_id === "soft-rate") {
      return reply({
        ok: false,
        error_code: 429,
        description: "Too Many Requests: retry after 9",
        parameters: { retry_after: 9 },
      });
    }
    return reply({
      ok: true,
      result: {
        message_id: 42,
        from: { id: 1, is_bot: true, first_name: "Bot" },
        chat: { id: 12345, type: "private" },
        date: 1_700_000_000,
        text: body.text,
      },
    });
  };
  const env = {
    TELEGRAM_BOT_TOKEN: TELEGRAM_TOKEN,
    TELEGRAM_API_URL: origin,
  };

  expect(
    await run(
      "send-telegram-message",
      { chat: "12345", text: "Hello there" },
      env,
    ),
  ).toEqual({
    output: { messageId: 42, chatId: 12345 },
    exitCode: 0,
  });
  expect(onlySeen("telegram")).toMatchObject({
    body: { chat_id: "12345", text: "Hello there" },
    url: `${origin}/bot${TELEGRAM_TOKEN}/sendMessage`,
    authorization: null,
  });

  // Telegram counts characters, not UTF-16 units.
  seen = [];
  expect(
    await run(
      "send-telegram-message",
      { chat: "12345", text: "😀".repeat(4096) },
      env,
    ),
  ).toEqual({ output: { messageId: 42, chatId: 12345 }, exitCode: 0 });
  expect(seen).toHaveLength(1);

  seen = [];
  const tooLong = await run(
    "send-telegram-message",
    { chat: "12345", text: "😀".repeat(4097) },
    env,
  );
  expect(tooLong.exitCode).not.toBe(0);
  expect(tooLong.output).toMatchObject({
    _tag: "InvalidAbilityInput",
    issue: expect.stringContaining("4096"),
  });
  expect(seen).toEqual([]);

  seen = [];
  const redirected = await run(
    "send-telegram-message",
    { chat: "redirect", text: "Hello" },
    env,
  );
  expect(errorOf(redirected.output)).toMatchObject({
    _tag: "RequestUncertain",
    reason: expect.stringContaining("redirects"),
  });
  expect(errorOf(redirected.output)?.reason).toContain("302");
  expect(seen).toHaveLength(1);

  seen = [];
  const proxy = await run(
    "send-telegram-message",
    { chat: "proxy", text: "Hello" },
    env,
  );
  expect(errorOf(proxy.output)).toMatchObject({
    _tag: "RequestUncertain",
    reason: expect.stringContaining("can have happened"),
  });
  expect(seen).toHaveLength(1);

  seen = [];
  const softFail = await run(
    "send-telegram-message",
    { chat: "soft-fail", text: "Hello" },
    env,
  );
  expect(errorOf(softFail.output)).toMatchObject({
    _tag: "RequestUncertain",
  });
  expect(seen).toHaveLength(1);

  seen = [];
  const softRate = await run(
    "send-telegram-message",
    { chat: "soft-rate", text: "Hello" },
    env,
  );
  expect(errorOf(softRate.output)).toMatchObject({
    _tag: "RequestUncertain",
  });
  expect(seen).toHaveLength(1);

  seen = [];
  const rate = await run(
    "send-telegram-message",
    { chat: "rate", text: "Hello" },
    env,
  );
  expect(errorOf(rate.output)).toMatchObject({
    _tag: "RequestFailed",
    reason: expect.stringContaining("17"),
  });
  expect(seen).toHaveLength(1);

  seen = [];
  const broken = await run(
    "send-telegram-message",
    { chat: "broken", text: "Hello" },
    env,
  );
  const brokenError = errorOf(broken.output);
  expect(brokenError?._tag).toBe("RequestUncertain");
  expect(brokenError?.reason).toContain("can have happened");
  expect(brokenError?.reason).not.toContain(TELEGRAM_TOKEN);

  seen = [];
  const denied = await run(
    "send-telegram-message",
    { chat: "12345", text: "Hello" },
    { ...env, TELEGRAM_BOT_TOKEN: "bad-token-0000" },
  );
  expect(errorOf(denied.output)).toMatchObject({
    _tag: "RequestFailed",
    reason: expect.stringContaining("Unauthorized"),
  });
  expect(seen).toHaveLength(1);

  seen = [];
  const missing = await run("send-telegram-message", {
    chat: "12345",
    text: "Hello",
  });
  expect(errorOf(missing.output)).toMatchObject({
    _tag: "SecretMissing",
    secret: "TELEGRAM_BOT_TOKEN",
  });
  expect(seen).toEqual([]);

  // The address with the token must not go into a trace.
  seen = [];
  traces = [];
  expect(
    await run(
      "send-telegram-message",
      { chat: "12345", text: "Hello" },
      {
        ...env,
        OTEL_TRACES_EXPORTER: "otlp",
        OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
        OTEL_EXPORTER_OTLP_ENDPOINT: origin,
      },
      asProgram,
    ),
  ).toEqual({ output: { messageId: 42, chatId: 12345 }, exitCode: 0 });
  const exported = traces.join("\n");
  expect(exported).toContain("send-telegram-message");
  expect(exported).not.toContain("http.request.method");
  expect(exported).not.toContain(TELEGRAM_TOKEN);
}, 60_000);

test("send-discord-message pings nobody, checks length, and hides the webhook", async () => {
  const webhook = `${origin}/api/webhooks/123/${DISCORD_SECRET}`;
  answer = async (request) => {
    const body = decodeDiscord(await request.json());
    if (body.content === "rate") {
      return reply(
        {
          message: "You are being rate limited.",
          retry_after: 0.5,
          global: false,
        },
        429,
      );
    }
    if (body.content === "broken") {
      return reply(
        {
          message: `Webhook token ${DISCORD_SECRET} at ${request.url} failed`,
        },
        500,
      );
    }
    if (body.content === "proxy") {
      return new Response("<html>a proxy</html>", { status: 200 });
    }
    return reply({
      id: "555",
      type: 0,
      channel_id: "1",
      content: body.content,
    });
  };
  const env = { DISCORD_WEBHOOK_URL: webhook, DISCORD_API_URL: origin };

  expect(
    await run(
      "send-discord-message",
      { content: "Hello @everyone" },
      env,
      asProgram,
    ),
  ).toEqual({ output: { messageId: "555" }, exitCode: 0 });
  const sent = onlySeen("discord");
  expect(sent.body).toEqual({
    content: "Hello @everyone",
    allowed_mentions: { parse: [] },
  });
  expect(new URL(sent.url).searchParams.get("wait")).toBe("true");

  // Discord counts characters, not UTF-16 units.
  seen = [];
  expect(
    await run("send-discord-message", { content: "😀".repeat(2000) }, env),
  ).toEqual({ output: { messageId: "555" }, exitCode: 0 });
  expect(seen).toHaveLength(1);

  seen = [];
  const tooLong = await run(
    "send-discord-message",
    { content: "😀".repeat(2001) },
    env,
  );
  expect(tooLong.output).toMatchObject({
    _tag: "InvalidAbilityInput",
    issue: expect.stringContaining("2000"),
  });
  expect(seen).toEqual([]);

  for (const wrong of [
    `${origin}/other/123/${DISCORD_SECRET}`,
    "https://discord.com.evil.example/api/webhooks/123/secret-value",
    `${origin}/api/webhooks/#x`,
    `${origin}/api/webhooks/only`,
    `${origin}/api/webhooks/123/${DISCORD_SECRET}/extra`,
  ]) {
    seen = [];
    const refused = await run(
      "send-discord-message",
      { content: "Hello" },
      { ...env, DISCORD_WEBHOOK_URL: wrong },
    );
    expect(errorOf(refused.output)).toMatchObject({
      _tag: "RequestFailed",
      reason: expect.stringContaining("webhook address"),
    });
    expect(seen).toEqual([]);
  }

  seen = [];
  const proxy = await run("send-discord-message", { content: "proxy" }, env);
  expect(errorOf(proxy.output)).toMatchObject({
    _tag: "RequestUncertain",
    reason: expect.stringContaining("can have happened"),
  });
  expect(seen).toHaveLength(1);

  seen = [];
  const rate = await run("send-discord-message", { content: "rate" }, env);
  expect(errorOf(rate.output)).toMatchObject({
    _tag: "RequestFailed",
    reason: expect.stringContaining("0.5"),
  });
  expect(seen).toHaveLength(1);

  seen = [];
  const broken = await run("send-discord-message", { content: "broken" }, env);
  const brokenError = errorOf(broken.output);
  expect(brokenError?._tag).toBe("RequestUncertain");
  expect(brokenError?.reason).toContain("can have happened");
  expect(brokenError?.reason).not.toContain(DISCORD_SECRET);
  expect(seen).toHaveLength(1);

  seen = [];
  const missing = await run("send-discord-message", { content: "Hello" });
  expect(errorOf(missing.output)).toMatchObject({
    _tag: "SecretMissing",
    secret: "DISCORD_WEBHOOK_URL",
  });
  expect(seen).toEqual([]);
}, 60_000);

test("private ntfy rejects non-loopback HTTP before dispatch and never follows redirects", async () => {
  const send = (address: string) =>
    run(
      "send-ntfy-message",
      { topic: "alerts", message: "Hello", requirePrivate: true },
      { NTFY_URL: `${address}/ntfy`, NTFY_ACCESS_TOKEN: NTFY_TOKEN },
    );
  answer = () => reply({ id: "unexpected" });
  const refused = await send(origin.replace("127.0.0.1", "0.0.0.0"));
  expect(seen).toEqual([]);
  expect(errorOf(refused.output)).toMatchObject({
    _tag: "RequestFailed",
    reason: expect.stringContaining("HTTPS"),
  });
  answer = () => Response.redirect(`${origin}/other`, 307);
  const redirected = await send(origin);
  expect(errorOf(redirected.output)?.reason).toContain("307");
  expect(onlySeen("ntfy").authorization).toBe(`Bearer ${NTFY_TOKEN}`);
});

test("send-ntfy-message sends with and without a token, and checks its limits", async () => {
  answer = async (request) => {
    const body = decodeNtfy(await request.json());
    if (body.message === "rate") {
      return new Response("slow down", {
        status: 429,
        headers: { "Retry-After": "12" },
      });
    }
    if (body.message === "broken") {
      return reply(
        {
          code: 50001,
          http: 500,
          error: `Failed at ${request.url} with ${request.headers.get("authorization") ?? ""}`,
        },
        500,
      );
    }
    if (body.message === "proxy") {
      return new Response("<html>a proxy</html>", { status: 200 });
    }
    return reply({
      id: "ntfy-1",
      time: 1_700_000_000,
      event: "message",
      topic: body.topic,
      message: body.message,
    });
  };

  const ntfyEnv = { NTFY_URL: `${origin}/ntfy` };
  expect(
    await run(
      "send-ntfy-message",
      {
        topic: "backup-alerts",
        message: "The backup is done.",
        title: "é".repeat(512),
        priority: 4,
        tags: ["white_check_mark"],
      },
      ntfyEnv,
    ),
  ).toEqual({ output: { messageId: "ntfy-1" }, exitCode: 0 });
  const plain = onlySeen("ntfy");
  expect(plain.authorization).toBeNull();
  expect(plain.body).toEqual({
    topic: "backup-alerts",
    message: "The backup is done.",
    title: "é".repeat(512),
    priority: 4,
    tags: ["white_check_mark"],
  });

  // A text cannot choose another server for the token.
  seen = [];
  const stranger = await run(
    "send-ntfy-message",
    {
      server: `${origin}/stranger`,
      topic: "backup-alerts",
      message: "Hello",
    },
    { ...ntfyEnv, NTFY_ACCESS_TOKEN: NTFY_TOKEN },
  );
  expect(stranger.output).toMatchObject({ _tag: "InvalidAbilityInput" });
  expect(seen).toEqual([]);

  seen = [];
  expect(
    await run(
      "send-ntfy-message",
      { topic: "private-topic", message: "Hello" },
      { ...ntfyEnv, NTFY_ACCESS_TOKEN: NTFY_TOKEN },
    ),
  ).toEqual({ output: { messageId: "ntfy-1" }, exitCode: 0 });
  expect(onlySeen("ntfy").authorization).toBe(`Bearer ${NTFY_TOKEN}`);

  seen = [];
  expect(
    await run(
      "send-ntfy-message",
      { topic: "backup-alerts", message: "Hello" },
      { NTFY_URL: `${origin}/ntfy-default` },
    ),
  ).toEqual({ output: { messageId: "ntfy-1" }, exitCode: 0 });
  expect(onlySeen("ntfy").url).toBe(`${origin}/ntfy-default`);

  seen = [];
  const tooLong = await run(
    "send-ntfy-message",
    { topic: "backup-alerts", message: "a".repeat(4097) },
    ntfyEnv,
  );
  expect(tooLong.output).toMatchObject({
    _tag: "InvalidAbilityInput",
    issue: expect.stringContaining("4096"),
  });
  expect(seen).toEqual([]);

  seen = [];
  const longTitle = await run(
    "send-ntfy-message",
    { topic: "backup-alerts", message: "Hello", title: "é".repeat(513) },
    ntfyEnv,
  );
  expect(longTitle.output).toMatchObject({
    _tag: "InvalidAbilityInput",
    issue: expect.stringContaining("1024"),
  });
  expect(seen).toEqual([]);

  seen = [];
  const badTopic = await run(
    "send-ntfy-message",
    { topic: "bad topic", message: "Hello" },
    ntfyEnv,
  );
  expect(badTopic.exitCode).not.toBe(0);
  expect(badTopic.output).toMatchObject({ _tag: "InvalidAbilityInput" });
  expect(seen).toEqual([]);

  seen = [];
  const rate = await run(
    "send-ntfy-message",
    { topic: "backup-alerts", message: "rate" },
    ntfyEnv,
  );
  expect(errorOf(rate.output)).toMatchObject({
    _tag: "RequestFailed",
    reason: expect.stringContaining("12"),
  });
  expect(seen).toHaveLength(1);

  seen = [];
  const broken = await run(
    "send-ntfy-message",
    { topic: "backup-alerts", message: "broken" },
    { ...ntfyEnv, NTFY_ACCESS_TOKEN: NTFY_TOKEN },
  );
  const brokenError = errorOf(broken.output);
  expect(brokenError?._tag).toBe("RequestUncertain");
  expect(brokenError?.reason).toContain("can have happened");
  expect(brokenError?.reason).not.toContain(NTFY_TOKEN);
  expect(seen).toHaveLength(1);

  seen = [];
  const proxy = await run(
    "send-ntfy-message",
    { topic: "backup-alerts", message: "proxy" },
    ntfyEnv,
  );
  expect(errorOf(proxy.output)).toMatchObject({
    _tag: "RequestUncertain",
    reason: expect.stringContaining("can have happened"),
  });
  expect(seen).toHaveLength(1);

  seen = [];
  const badUrl = await run(
    "send-ntfy-message",
    { topic: "backup-alerts", message: "Hello" },
    { NTFY_URL: "not a url" },
  );
  expect(errorOf(badUrl.output)).toMatchObject({
    _tag: "RequestFailed",
    reason: expect.stringContaining("No connection"),
  });
  expect(seen).toEqual([]);

  // A token that is set but cannot be read is not the same as no token.
  seen = [];
  const unreadable = await run(
    "send-ntfy-message",
    { topic: "backup-alerts", message: "Hello" },
    {
      ...ntfyEnv,
      NTFY_ACCESS_TOKEN: "op://vault/item/field",
      PATH: "/nonexistent",
    },
  );
  expect(errorOf(unreadable.output)).toMatchObject({
    _tag: "SecretMissing",
    secret: "NTFY_ACCESS_TOKEN",
    isSet: true,
  });
  expect(seen).toEqual([]);
}, 60_000);

test("each input field shows its meaning and limit in the contract", async () => {
  const telegram = await show("send-telegram-message");
  expect(telegram["chat"]?.description).toContain("@mychannel");
  expect(telegram["text"]?.description).toContain("4096");
  const discord = await show("send-discord-message");
  expect(discord["content"]?.description).toContain("2000");
  const ntfy = await show("send-ntfy-message");
  expect(ntfy["topic"]?.description).toContain("64");
  expect(ntfy["message"]?.description).toContain("4096");
  expect(ntfy["title"]?.description).toContain("1024");
  expect(ntfy["priority"]?.description).toContain("5");
  expect(ntfy["tags"]?.description).toContain("emoji");
}, 60_000);
