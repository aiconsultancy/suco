import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addFor } from "./fixtures/add.ts";
import { asProgram, runAbility } from "./fixtures/run.ts";

const BOT = "bot-token-of-nobody";
const USER = "user-token-of-nobody";
const READ = "read-slack-messages";
const FIND = "find-slack-messages";
const TEAM = "C012TEAM01";
const START = 1_798_365_600;
/** A time in seconds after the start, as Slack writes it. */
const ts = (second: number) => `${START + second}.000200`;
const at = (second: number) => new Date((START + second) * 1000).toISOString();
const linkTo = (second: number, channel = TEAM) =>
  `https://acme.slack.com/archives/${channel}/p${START + second}000200`;

interface Message {
  readonly ts: string;
  readonly text?: string;
  readonly user?: string;
  readonly [more: string]: unknown;
}
const said = (second: number, text: string, more = {}): Message => ({
  type: "message",
  user: "U0ADA00001",
  ts: ts(second),
  text,
  ...more,
});
/** The first message of a thread, and its replies in the seconds after it. */
const thread = (second: number, count: number) => {
  const thread_ts = ts(second);
  return {
    first: said(second, `Thread ${second}`, { thread_ts, reply_count: count }),
    replies: Array.from({ length: count }, (_, i) =>
      said(second + 1 + i, `Reply ${i + 1}`, { user: "U0BOB00001", thread_ts }),
    ),
  };
};
const channel = (id: string, name: string) => ({
  id,
  name,
  is_channel: true,
  is_archived: false,
});
const PEOPLE: Readonly<
  Record<string, { display_name: string; real_name: string }>
> = {
  U0ADA00001: { display_name: "ada", real_name: "Ada Lovelace" },
  U0BOB00001: { display_name: "", real_name: "Bob Byte" },
};

const world: {
  channels: Array<ReturnType<typeof channel>>;
  messages: Array<Message>;
  /** The replies of a thread, by the `ts` of its first message. */
  replies: Record<string, Array<Message>>;
  /** What more is in the answer to a method. */
  more: Record<string, object>;
  /** What a method gives in place of its answer. */
  instead: Record<
    string,
    (params: URLSearchParams) => Response | undefined | Promise<Response>
  >;
  asked: Array<{
    method: string;
    token: string;
    params: Record<string, string>;
  }>;
} = {
  channels: [],
  messages: [],
  replies: {},
  more: {},
  instead: {},
  asked: [],
};
beforeEach(() => {
  world.channels = [
    channel("C012GENER1", "general"),
    channel("C012OLD001", "team-old"),
    channel(TEAM, "team"),
  ];
  world.messages = [said(10, "Hello")];
  world.replies = {};
  world.more = {};
  world.instead = {};
  world.asked = [];
});

const refuse = (error: string, more = {}) =>
  Response.json({ ok: false, error, ...more });
/** A part of a list. The cursor is the number of the first one. */
const pageOf = <A>(
  all: ReadonlyArray<A>,
  params: URLSearchParams,
  most = 999,
) => {
  const from = Number(params.get("cursor") ?? 0);
  const to = from + Math.min(Number(params.get("limit")), most);
  return {
    items: all.slice(from, to),
    response_metadata: { next_cursor: to < all.length ? String(to) : "" },
  };
};
/**
 * The messages between two times, the oldest first. Slack fills a part from the newest end, but with
 * only `oldest` from the other one. It ignores a cursor here, because a real one leaves messages out.
 */
const between = (all: ReadonlyArray<Message>, params: URLSearchParams) => {
  const oldest = params.get("oldest");
  const latest = params.get("latest");
  const limit = Number(params.get("limit"));
  const found = all
    .filter(
      (one) =>
        Number(one.ts) > Number(oldest ?? 0) &&
        Number(one.ts) < Number(latest ?? Infinity),
    )
    .toSorted((one, other) => Number(one.ts) - Number(other.ts));
  return {
    messages:
      oldest !== null && latest === null
        ? found.slice(0, limit)
        : found.slice(-limit),
    has_more: found.length > limit,
  };
};

/** What each method gives, with the forms of the documentation of December 2026. */
const METHODS: Readonly<Record<string, (params: URLSearchParams) => object>> = {
  "auth.test": () => ({
    url: "https://acme.slack.com/",
    team: "Acme",
    user: "suco",
  }),
  "conversations.list": (params) => {
    // Slack leaves out what does not fit only after it took a part, so a part can be small.
    const { items, response_metadata } = pageOf(world.channels, params, 2);
    return { channels: items, response_metadata };
  },
  "conversations.info": (params) => {
    const found = world.channels.find(({ id }) => id === params.get("channel"));
    return found
      ? { channel: found }
      : { ok: false, error: "channel_not_found" };
  },
  "users.info": (params) => {
    const profile = PEOPLE[params.get("user") ?? ""];
    return profile
      ? {
          user: {
            id: params.get("user"),
            name: "login",
            real_name: profile.real_name,
            profile: {
              ...profile,
              email: "ada@example.com",
              image_512: "https://pictures.example.com/ada.jpg",
            },
          },
        }
      : { ok: false, error: "user_not_found" };
  },
  "conversations.history": (params) => {
    const { messages, has_more } = between(world.messages, params);
    return { messages: messages.toReversed(), has_more };
  },
  "conversations.replies": (params) => {
    const wanted = params.get("ts") ?? "";
    const reply = Object.values(world.replies)
      .flat()
      .find((one) => one.ts === wanted);
    if (reply) {
      return { messages: [reply], has_more: false };
    }
    const first = world.messages.find((one) => one.ts === wanted);
    const { messages, has_more } = between(world.replies[wanted] ?? [], params);
    return first
      ? { messages: [first, ...messages], has_more }
      : { ok: false, error: "thread_not_found" };
  },
};
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (request) => {
    const url = new URL(request.url);
    const method = url.pathname.replace("/api/", "");
    const params = new URLSearchParams(await request.text());
    const token = request.headers.get("authorization")?.slice(7) ?? "";
    world.asked.push({ method, token, params: Object.fromEntries(params) });
    if (![BOT, USER].includes(token)) {
      return refuse("invalid_auth");
    }
    const isForm = request.headers
      .get("content-type")
      ?.startsWith("application/x-www-form-urlencoded");
    if (request.method !== "POST" || !isForm || url.search !== "") {
      return refuse("invalid_form_data");
    }
    const instead = await world.instead[method]?.(params);
    return (
      instead ??
      Response.json({
        ok: true,
        ...METHODS[method]?.(params),
        ...world.more[method],
      })
    );
  },
});

const home = mkdtempSync(join(tmpdir(), "suco-slack-"));
beforeAll(() => addFor(home, "slack"));
afterAll(async () => {
  rmSync(home, { recursive: true, force: true });
  await server.stop(true);
});
const API = `http://127.0.0.1:${String(server.port)}/api`;
const run = async (
  name: string,
  input: object,
  env: Readonly<Record<string, string | undefined>> = {},
  speed = 1,
) => {
  const tokens = { SLACK_BOT_TOKEN: BOT, SLACK_USER_TOKEN: USER };
  const { output, text } = await runAbility(name, input, {
    folder: home,
    env: { SLACK_API_URL: API, ...tokens, ...env },
    speed,
  });
  for (const secret of [BOT, USER, "ada@example.com", "pictures.example.com"]) {
    expect(text).not.toContain(secret);
  }
  return output;
};
const read = (of: object, more = {}) => run(READ, { of, ...more });
const failure = (reason: string) => ({
  error: { _tag: "RequestFailed", reason: expect.stringContaining(reason) },
});
const askedFor = (method: string) =>
  world.asked
    .filter((one) => one.method === method)
    .map(({ params }) => params);

test("a channel has its messages as people see them, the newest first", async () => {
  world.messages = [
    said(10, "Hi <@U0BOB00001>, see <#C012GENER1> and <#C012OLD001|old>"),
    said(
      20,
      "<https://a.io/x|the page> <https://a.io> a &lt;@U0ADA00001&gt; &amp;lt; <!here> <!subteam^S123|@ops> <!date^1392734382^{date}|18 February>",
      { user: "U0BOB00001" },
    ),
    {
      ts: ts(30),
      bot_id: "B0GRAFANA1",
      bot_profile: { name: "Grafana" },
      text: "",
      attachments: [
        {
          title: "Disk is full",
          text: "on db-1 for <@U0ADA00001>",
          fallback: "x",
        },
        { fallback: "Only this" },
      ],
      files: [
        { id: "F1", name: "graph.png" },
        { id: "F2", mode: "tombstone" },
      ],
    },
  ];
  const plain = {
    truncated: false,
    attachments: [],
    files: [],
    replyCount: 0,
    replies: [],
  };
  expect(await read({ channel: "team" })).toEqual({
    channel: "team",
    messages: [
      {
        ...plain,
        at: at(30),
        author: "Grafana",
        text: "",
        url: linkTo(30),
        attachments: ["Disk is full: on db-1 for @ada", "Only this"],
        files: ["graph.png", "without a name"],
      },
      {
        ...plain,
        at: at(20),
        author: "Bob Byte",
        text: "[the page](https://a.io/x) https://a.io a <@U0ADA00001> &lt; @here @ops 18 February",
        url: linkTo(20),
      },
      {
        ...plain,
        at: at(10),
        author: "ada",
        text: "Hi @Bob Byte, see #general and #old",
        url: linkTo(10),
      },
    ],
    unreadable: [],
    next: null,
    isLimited: false,
  });
  // Each person one time only.
  expect(askedFor("users.info")).toHaveLength(2);
});

test("a time is exact, and a long list comes in parts", async () => {
  world.messages = Array.from({ length: 60 }, (_, i) => said(i, `${i}`));
  const of = { channel: TEAM, since: at(5), until: at(57) };
  expect(await read(of)).toMatchObject({
    messages: { length: 50, 0: { text: "56" }, 49: { text: "7" } },
    next: ts(7),
  });
  expect(await read(of, { next: ts(7) })).toMatchObject({
    messages: [{ text: "6" }, { text: "5" }],
    next: null,
  });
  // Many messages can be in the same second.
  const inSecond = (part: string) => at(5).replace(".000Z", `.${part}Z`);
  expect(
    await read({
      channel: TEAM,
      since: inSecond("000"),
      until: inSecond("500"),
    }),
  ).toMatchObject({ messages: [{ text: "5" }], next: null });
  // Without an end, it also starts with the newest.
  expect(await read({ channel: TEAM, since: at(5) })).toMatchObject({
    messages: { length: 50, 0: { text: "59" }, 49: { text: "10" } },
    next: ts(10),
  });
  // The ID was there already, so nobody looked for the name.
  expect(askedFor("conversations.list")).toEqual([]);
  world.messages = [];
  world.more = { "conversations.history": { is_limited: true } };
  expect(await read(of)).toMatchObject({ messages: [], isLimited: true });
});

test("a long text is cut, and no half of an emoji is left", async () => {
  world.messages = [
    said(1, `${"a".repeat(3999)}😀`),
    said(2, "b".repeat(4000)),
    said(3, "Short", { attachments: [{ text: "c".repeat(4001) }] }),
  ];
  expect(await read({ channel: "team" })).toMatchObject({
    messages: [
      { truncated: true, attachments: ["c".repeat(4000)] },
      { text: "b".repeat(4000), truncated: false },
      { text: `${"a".repeat(3999)}\uFFFD`, truncated: true },
    ],
  });
});

test("a message has its replies, and it says which ones are missing", async () => {
  const [short, long, away] = [
    thread(100, 2),
    thread(200, 150),
    thread(400, 1),
  ];
  world.messages = [short.first, long.first, away.first, said(500, "Alone")];
  world.replies = { [ts(100)]: short.replies, [ts(200)]: long.replies };
  world.instead = {
    "conversations.replies": (params) =>
      params.get("ts") === ts(400)
        ? new Response("", { status: 429, headers: { "retry-after": "60" } })
        : undefined,
  };
  expect(await read({ channel: "team" })).toMatchObject({
    messages: [
      { text: "Alone", replyCount: 0, replies: [] },
      { text: "Thread 400", replyCount: 1, replies: [] },
      {
        text: "Thread 200",
        replyCount: 150,
        replies: { length: 100, 0: { text: "Reply 1" } },
      },
      {
        text: "Thread 100",
        replyCount: 2,
        replies: [
          {
            text: "Reply 1",
            author: "Bob Byte",
            url: `${linkTo(101)}?thread_ts=${ts(100)}&cid=${TEAM}`,
          },
          { text: "Reply 2" },
        ],
      },
    ],
    unreadable: [
      { url: linkTo(400), reason: expect.stringContaining("wait 60 before") },
    ],
  });
});

test("the link of a message gives its thread in parts, and the token goes only to Slack", async () => {
  const { first, replies } = thread(100, 220);
  world.messages = [first];
  world.replies = { [ts(100)]: replies };
  const partOf = (from: number, to: number, next: string | null) => ({
    channel: "team",
    messages: [
      {
        text: "Thread 100",
        replyCount: 220,
        replies: {
          length: to - from + 1,
          0: { text: `Reply ${from}` },
          [to - from]: { text: `Reply ${to}` },
        },
      },
    ],
    next,
  });
  const other = linkTo(100).replace("acme.slack.com", "slack.example.com");
  expect(await read({ thread: other })).toMatchObject(partOf(1, 100, ts(200)));
  // These are links of a reply. Slack itself gives only the reply for the second one.
  const reply = `${linkTo(150)}?thread_ts=${ts(100)}&cid=${TEAM}`;
  expect(await read({ thread: reply }, { next: ts(200) })).toMatchObject(
    partOf(101, 200, ts(300)),
  );
  expect(await read({ thread: linkTo(150) }, { next: ts(300) })).toMatchObject(
    partOf(201, 220, null),
  );
  expect(await read({ thread: linkTo(999) })).toMatchObject(
    failure("thread_not_found"),
  );
  // A message without replies is a thread too.
  world.messages = [said(5, "Alone")];
  expect(await read({ thread: linkTo(5) })).toMatchObject({
    messages: [{ text: "Alone", replyCount: 0, replies: [] }],
    next: null,
  });
  expect(
    await read({ thread: "https://acme.slack.com/archives/C012TEAM01" }),
  ).toMatchObject({
    _tag: "InvalidAbilityInput",
  });
});

test("a name must be there exactly one time", async () => {
  expect(await read({ channel: "#Team" })).toMatchObject({ channel: "team" });
  // The link of a channel has its ID, so nobody looks for a name.
  world.asked = [];
  const link = `https://acme.slack.com/archives/${TEAM}`;
  expect(await read({ channel: link })).toMatchObject({ channel: "team" });
  expect(askedFor("conversations.list")).toEqual([]);
  expect(await read({ channel: "tea" })).toMatchObject(
    failure("There is no channel tea,"),
  );
  world.channels.push(channel("C012TEAM02", "team"));
  expect(await read({ channel: "team" })).toMatchObject(
    failure(
      `More than one channel has the name team. Give the ID of one: ${TEAM}, C012TEAM02`,
    ),
  );
  expect(askedFor("conversations.history")).toHaveLength(1);
});

test("the token of a person goes first, and without one that of the app", async () => {
  const tokens = () => new Set(world.asked.map(({ token }) => token));
  await read({ channel: "team" });
  expect(tokens()).toEqual(new Set([USER]));
  world.asked = [];
  await run(READ, { of: { channel: "team" } }, { SLACK_USER_TOKEN: undefined });
  expect(tokens()).toEqual(new Set([BOT]));
  const none = { SLACK_USER_TOKEN: undefined, SLACK_BOT_TOKEN: undefined };
  expect(await run(READ, { of: { channel: "team" } }, none)).toMatchObject({
    error: { _tag: "SecretMissing", secret: "SLACK_BOT_TOKEN" },
  });
});

test("an error of Slack says what to do, also with the status 200", async () => {
  const cases = [
    ["not_in_channel", {}, "Somebody must write /invite"],
    ["channel_not_found", {}, "or it is private"],
    [
      "missing_scope",
      { needed: "channels:history" },
      "missing_scope. channels:history. Add this right",
    ],
    ["token_expired", {}, "conversations.history: token_expired"],
    ["something_new", {}, "conversations.history: something_new"],
  ] as const;
  for (const [error, more, reason] of cases) {
    world.instead = { "conversations.history": () => refuse(error, more) };
    expect(await read({ channel: TEAM })).toMatchObject(failure(reason));
  }
  world.instead = {
    "conversations.history": () =>
      new Response("", { status: 429, headers: { "retry-after": "30" } }),
  };
  expect(await read({ channel: TEAM })).toMatchObject(
    failure("wait 30 before you try again"),
  );
  // A server that repeats the token. `run` looks for it in all that comes out.
  world.instead = {
    "conversations.history": () => new Response(`No ${USER}`, { status: 403 }),
  };
  expect(await read({ channel: TEAM })).toMatchObject(failure("HTTP 403"));
  expect(
    await run(
      READ,
      { of: { channel: TEAM } },
      { SLACK_USER_TOKEN: "wrong-token" },
    ),
  ).toMatchObject(
    failure("auth.test: invalid_auth. The token is wrong. Copy it again"),
  );
});

test("without the right to see names, the IDs are there", async () => {
  world.messages = [
    said(1, "<@U0STRANGE1> in <#C012SECRET>", { user: "U0STRANGE1" }),
  ];
  world.instead = {
    "conversations.info": () =>
      refuse("missing_scope", { needed: "channels:read" }),
  };
  expect(await read({ channel: TEAM })).toMatchObject({
    channel: TEAM,
    messages: [{ author: "U0STRANGE1", text: "@U0STRANGE1 in #C012SECRET" }],
  });
});

const hit = (second: number, content: string, more = {}) => ({
  author_name: "Ada Lovelace",
  author_user_id: "U0ADA00001",
  team_id: "T0123456",
  channel_id: TEAM,
  channel_name: "team",
  message_ts: ts(second),
  content,
  is_author_bot: false,
  permalink: linkTo(second),
  ...more,
});
const found = (messages: ReadonlyArray<object>, more = {}) => ({
  "assistant.search.context": { results: { messages }, ...more },
});

test("a search looks only in public channels if nobody asks for more", async () => {
  world.more = found([
    hit(10, "The outage is over, thanks <@U0BOB00001>"),
    hit(20, "Down", { author_name: "", channel_name: null }),
  ]);
  const query = "What was the outage?";
  expect(await run(FIND, { query, since: at(0), until: at(60) })).toEqual({
    messages: [
      {
        at: at(10),
        author: "Ada Lovelace",
        channel: "team",
        text: "The outage is over, thanks @Bob Byte",
        truncated: false,
        url: linkTo(10),
      },
      expect.objectContaining({ author: "U0ADA00001", channel: TEAM }),
    ],
    more: false,
    next: null,
  });
  await run(FIND, { query, where: ["private_channel", "im"], next: "abc" });
  const base = {
    query,
    content_types: "messages",
    include_bots: "true",
    include_archived_channels: "true",
    limit: "20",
  };
  expect(askedFor("assistant.search.context")).toEqual([
    {
      ...base,
      channel_types: "public_channel",
      after: String(START),
      before: String(START + 60),
    },
    { ...base, channel_types: "private_channel,im", cursor: "abc" },
  ]);
  expect(new Set(world.asked.map(({ token }) => token))).toEqual(
    new Set([USER]),
  );
});

test("a search says if there is more, and never that there is nothing if Slack did not look", async () => {
  world.more = found([hit(1, "x")], {
    response_metadata: { next_cursor: "def" },
  });
  expect(await run(FIND, { query: "x" })).toMatchObject({
    more: true,
    next: "def",
  });
  world.more = found([hit(1, "x")], {
    page_limit_reached: true,
    response_metadata: { next_cursor: "" },
  });
  expect(await run(FIND, { query: "x" })).toMatchObject({
    more: true,
    next: null,
  });
  world.more = found([]);
  expect(await run(FIND, { query: "x" })).toEqual({
    messages: [],
    more: false,
    next: null,
  });
  world.more = found([], { failed_content_types: ["messages"] });
  expect(await run(FIND, { query: "x" })).toMatchObject(
    failure("could not search"),
  );
  world.more = found([], { warning: "content_type_search_failed" });
  expect(await run(FIND, { query: "x" })).toMatchObject(
    failure("could not search"),
  );
  world.more = { "assistant.search.context": { results: {} } };
  expect(await run(FIND, { query: "x" })).toMatchObject(
    failure("could not search"),
  );
  world.instead = {
    "assistant.search.context": () => refuse("not_allowed_token_type"),
  };
  expect(await run(FIND, { query: "x" })).toMatchObject(
    failure("the other kind of token"),
  );
});

test("a server that says nothing ends in time", async () => {
  world.instead = { "auth.test": () => new Promise<Response>(() => {}) };
  expect(await run(READ, { of: { channel: "team" } }, {}, 200)).toMatchObject(
    failure("No answer in 30 seconds"),
  );
  // Each answer is in time, but not all of them together. On a slow computer, one can also be too late.
  world.channels = Array.from({ length: 60 }, (_, i) =>
    channel(`C0${i}000000`, `x${i}`),
  );
  world.instead = {
    "conversations.list": async (params) => {
      await Bun.sleep(100);
      return Response.json({
        ok: true,
        ...METHODS["conversations.list"]?.(params),
      });
    },
  };
  expect(await run(READ, { of: { channel: "team" } }, {}, 100)).toMatchObject({
    error: {
      reason: expect.stringMatching(/^No answer in (?:30|120) seconds/u),
    },
  });
  const people = Array.from({ length: 100 }, (_, i) => `<@U0MANY${i}>`);
  world.more = found([hit(1, people.join(" "))]);
  world.instead = {
    "users.info": async () => {
      await Bun.sleep(100);
      return refuse("user_not_found");
    },
  };
  expect(await run(FIND, { query: "x" }, {}, 100)).toMatchObject(
    failure("No answer in 120 seconds"),
  );
});

test("as a program, it ends", async () => {
  const env = { SLACK_API_URL: API, SLACK_BOT_TOKEN: BOT };
  const input = { of: { channel: "team" } };
  const { output } = await runAbility(
    READ,
    input,
    { folder: home, env },
    asProgram,
  );
  expect(output).toMatchObject({ messages: [{ text: "Hello" }] });
});
