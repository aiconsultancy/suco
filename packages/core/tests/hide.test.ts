import { expect, test } from "bun:test";
import { endOfLog, hidePrivate, hideSecrets } from "suco/hide";

const { raw } = String;
// In parts, because a scanner looks for secrets in this repository too.
const JWT = `eyJ${"hbGciOi1"}.eyJ${"yb2xlIjo1"}.${"of-nobody"}`;
const HEX = "0f".repeat(28);
const BASE64 = `${"aB3/".repeat(21)}==`;
const PEM = (what: string, text: string) =>
  `-----${what} RSA PRIVATE ${"KEY"}-----${text}`;
/** Lines as in a real key: all have 64 characters, but not the last one. */
const bodyOf = (name: string, lines: number) =>
  Array.from({ length: lines }, (_, at) =>
    new Bun.CryptoHasher("sha512")
      .update(`${name} ${String(at)}`)
      .digest("base64")
      .slice(0, at === lines - 1 ? 38 : 64),
  );
const keyOf = (name: string, lines: number) =>
  [PEM("BEGIN", ""), ...bodyOf(name, lines), PEM("END", "")].join("\n");

test.each([
  // What has a form of its own.
  [`apikey ${JWT}!`, "apikey <token>!"],
  [`with sb_secret_${"of-nobody"}.`, "with <key>."],
  [`with sbp_${"of_nobody1"}.`, "with <key>."],
  [`with ghp_${"ofnobody"} and glpat-${"of-nobody"}`, "with <key> and <key>"],
  [`xoxb-${"1-of-nobody"}, dop_v1_${HEX}`, "<key>, <key>"],
  [`hf_${"ofNobody"}, xoxc-${"1-a"}, shpat_${HEX}`, "<key>, <key>, <key>"],
  [`key ${"sk_live_"}${"aB3".repeat(8)}`, "key <key>"],
  [`opaque ${"aB3_".repeat(12)}`, "opaque <key>"],
  [`opaque ${"xK9".repeat(10)}`, "opaque <key>"],
  [
    `a\n${PEM("BEGIN", "\nProc-Type: 4\n\nabc\n")}${PEM("END", "\nb")}`,
    "a\n<key>\nb",
  ],
  [`a ${PEM("BEGIN", raw`\nabc`)}`, "a <key>"],
  [`-----BEGIN PGP PRIVATE ${"KEY"} BLOCK-----\nabc`, "<key>"],
  // The start of the key is not in the text.
  [`${keyOf("a", 9).slice(70)}\nnext`, "<key>\nnext"],
  [`${keyOf("a", 9).slice(-50)}\nnext`, "<key>\nnext"],
  [`It is new.\n${keyOf("a", 9).slice(32)}\nnext`, "It is new.\n<key>\nnext"],
  [
    `10:00 web: up\n${keyOf("a", 9)
      .slice(32)
      .replaceAll(/^/gmu, "10:01 web: ")
      .replaceAll("\n", "\r\n")}\r\nnext`,
    "10:00 web: up\n<key>\r\nnext",
  ],
  ["with bearer abc.def-123/4==", "with bearer <token>"],
  ["Basic dXNlcjpwYXNz, Basic authenticated-1", "Basic <token>, Basic <token>"],
  // An address.
  [
    `Go to https://a.io/x?token=${HEX}&type=magiclink#access_token=abc now`,
    "Go to https://a.io/x?token=<hidden>&type=<hidden>#access_token=<hidden> now",
  ],
  [
    "GET https://a.blob.core.windows.net/a.pdf?sv=2026-01-01&sig=abc%3D failed",
    "GET https://a.blob.core.windows.net/a.pdf?sv=<hidden>&sig=<hidden> failed",
  ],
  [
    "to https%3A%2F%2Fa.io%2F%23access_token%3Dabc now",
    "to https%3A%2F%2Fa.io%2F%23access_token%3D<hidden> now",
  ],
  [
    "postgresql://postgres:hun@ter/2@db.a.io:5432/postgres",
    "postgresql://postgres:<hidden>@db.a.io:5432/postgres",
  ],
  ["redis://:hun@ter/2@shop.redis:6380", "redis://:<hidden>@shop.redis:6380"],
  ["redis://:12345@shop.redis:6380", "redis://:<hidden>@shop.redis:6380"],
  ["http://a.io:80?of=ada@a.io&page=2", "http://a.io:80?of=<hidden>&page=2"],
  ["/callback?code=1234&page=2", "/callback?code=<hidden>&page=2"],
  ['Get "/a?token=ab1": refused', 'Get "/a?token=<hidden>": refused'],
  ["/a?signature=ab1&page=2 ok", "/a?signature=<hidden>&page=2 ok"],
  ["/a?code=123,ab4 ok", "/a?code=<hidden> ok"],
  ["DB_PASSWORD=<hidden>&ab1 ok", "DB_PASSWORD=<hidden> ok"],
  [raw`password="""a\"""of nobody\\""" b`, "password=<hidden> b"],
  ['password="""of nobody\\', "password=<hidden>"],
  ['password="""\n"a"\nof nobody\n""" b', "password=<hidden> b"],
  ["password='''\n'a'\nof nobody", "password=<hidden>"],
  // A header.
  ["Authorization: a-key of ada\nHost: a", "Authorization: <hidden>\nHost: a"],
  ["Authorization: SharedKey shop:abc=", "Authorization: <hidden>"],
  ["set-cookie: a=b; c=d", "set-cookie: <hidden>"],
  ["Cookie: a=b; c=d\nnext", "Cookie: <hidden>\nnext"],
  ["cookie: null; session=b", "cookie: <hidden>"],
  ["authorization: undefinedKey", "authorization: <hidden>"],
  // A name and its value.
  ["DB_PASSWORD=hunter2, next", "DB_PASSWORD=<hidden>, next"],
  // The colours of a terminal can be in the middle of it. `tput sgr0` ends one with `ESC ( B`.
  ["\u001B[31mDB_PASSWORD\u001B(B\u001B[m=of-nobody", "DB_PASSWORD=<hidden>"],
  [
    "\u001B]8;;https://a.io\nup\ntoken=ab1\u0007",
    "8;;https://a.io\nup\ntoken=<hidden>",
  ],
  [
    "\u001B]8;;https://a.io\u0007api_\u001B[1;38:5:9mkey\u001B[K: ab1\u001B]8;;\u001B\\",
    "api_key: <hidden>",
  ],
  [
    "DB_\u001B[31mPASSWORD\u001B[0m=of-nobody-1, next",
    "DB_PASSWORD=<hidden>, next",
  ],
  [
    `\u001B[2m${PEM("BEGIN", "")}\u001B[0m\n\u001B[2m${"aB3/".repeat(16)}\u001B[0m\n\u001B[2m${PEM("END", "")}\u001B[0m\nb`,
    "<key>\nb",
  ],
  [
    `\u001B[2m${"aB3/".repeat(16)}\u001B[0m\n\u001B[2m${PEM("END", "")}\u001B[0m\nb`,
    "<key>\nb",
  ],
  ["DB_TOKEN=11", "DB_TOKEN=<hidden>"],
  ['password = """of nobody"""\nport = 1', "password = <hidden>\nport = 1"],
  ["password: '''of nobody'''", "password: <hidden>"],
  [`amqp://ada:p${JWT}/x@mq.a.io/shop`, "amqp://ada:<hidden>@mq.a.io/shop"],
  ["dump --password hunter2 shop", "dump --password <hidden> shop"],
  [
    '--api-key "of nobody" --db-token  a1',
    "--api-key <hidden> --db-token  <hidden>",
  ],
  ["jwt_secret: abc123", "jwt_secret: <hidden>"],
  ["client-secret: abc123", "client-secret: <hidden>"],
  [`api_key: ${"sk_live_"}abc123, 7`, "api_key: <hidden>, 7"],
  ["account-key=abc", "account-key=<hidden>"],
  ["userOtp: 123456", "userOtp: <hidden>"],
  ["otpCode=123456, totp=123456", "otpCode=<hidden>, totp=<hidden>"],
  ["password=123, token=1234", "password=<hidden>, token=<hidden>"],
  [
    "passphrase=abc, MASTER_KEY=abc",
    "passphrase=<hidden>, MASTER_KEY=<hidden>",
  ],
  ["password => 'a b', next", "password => <hidden>, next"],
  [':password=>"a b", next', ":password=><hidden>, next"],
  ["password := abc, next", "password := <hidden>, next"],
  ["if token == 'a b' {", "if token == <hidden> {"],
  ["PWD=/aB3+x= next", "PWD=<hidden> next"],
  ["Uid=sa;Pwd=/app;MYSQL_PWD=/app", "Uid=sa;Pwd=<hidden>;MYSQL_PWD=<hidden>"],
  ["password_file_text=abc", "password_file_text=<hidden>"],
  ["password: nullable1", "password: <hidden>"],
  [
    `AccountName=shop;AccountKey=${BASE64};EndpointSuffix=core.windows.net`,
    "AccountName=shop;AccountKey=<hidden>;EndpointSuffix=core.windows.net",
  ],
  [
    `Endpoint=sb://a.windows.net/;SharedAccessKeyName=root;SharedAccessKey=${BASE64}`,
    "Endpoint=sb://a.windows.net/;SharedAccessKeyName=root;SharedAccessKey=<hidden>",
  ],
  [
    "Server=tcp:a.windows.net;User ID=app;Password=a b;Encrypt=True",
    "Server=tcp:a.windows.net;User ID=app;Password=<hidden> b;Encrypt=True",
  ],
  // In quotes, and in a list.
  ["password 'it''s mine' now", "password <hidden> now"],
  ["password='it''s a b' failed", "password=<hidden> failed"],
  [raw`PASSWORD E'it\'s mine' now`, "PASSWORD <hidden> now"],
  [raw`{"password":"a\"b c","id":7}`, '{"password":<hidden>,"id":7}'],
  [
    raw`{\"client_secret\":\"a b\",\"id\":7}`,
    raw`{\"client_secret\":<hidden>,\"id\":7}`,
  ],
  ['{"tokens":["a b","c]d"],"id":7}', '{"tokens":<hidden>,"id":7}'],
  ['{"cookie":["a=]b; c=\\"]d"],"id":7}', '{"cookie":<hidden>,"id":7}'],
  ['{"cookie": [\n  "a=b",\n  "c"\n]}', '{"cookie": <hidden>}'],
  ['{"cookie":[],"id":7}', '{"cookie":<hidden>,"id":7}'],
  ['{"tokens":["a", 5, "b c"],"id":7}', '{"tokens":<hidden>,"id":7}'],
  [
    raw`"{\"cookie\":[\"a=]b\",\"c\"],\"id\":7}"`,
    raw`"{\"cookie\":<hidden>,\"id\":7}"`,
  ],
  ['{"cookies":{"a":"b c","d":"}"},"id":7}', '{"cookies":<hidden>,"id":7}'],
  ["cookies: {\n  a: 'b c',\n  d: 'e'\n} next", "cookies: <hidden> next"],
  // Somebody cut it.
  ['{"cookie":["a=]b; c', '{"cookie":<hidden>'],
  ['{"password":"a b\nc', '{"password":<hidden>'],
])("hideSecrets hides what gives access: %s", (text, shown) => {
  expect(hideSecrets(text)).toBe(shown);
  expect(hidePrivate(text)).toBe(shown);
  expect(hideSecrets(shown)).toBe(shown);
});

test.each(["cookie", "authorization", "password"])(
  "a value of %s in quotes goes to its real end, also in JSON in JSON",
  (name) => {
    const json = JSON.stringify({ [name]: 'a "b"; c\\', id: 7 });
    const twice = JSON.stringify(json);
    for (const text of [json, twice, JSON.stringify(twice)]) {
      expect(hideSecrets(text).replaceAll("\\", "")).toContain(
        `"${name}":<hidden>,"id":7}`,
      );
      const cut = text.slice(0, text.indexOf(" c"));
      expect(hideSecrets(cut)).toEndWith(":<hidden>");
    }
  },
);

test.each([
  // The reason of an error.
  "invalid token: signature is invalid",
  "--password is required, use --password-stdin or --token-file /run/a1",
  "unknown flag --token in this command",
  "serve --max-tokens 4096 --port 80",
  "token expired at 2026-12-27T10:00:20.000Z",
  'password authentication failed for user "ada"',
  "Password should be at least 6 characters",
  "secret not found",
  'MountVolume.SetUp failed for volume "db" : secret "db-1" not found',
  "couldn't find key DB_PASSWORD in Secret shop/db-1",
  "key does not exist",
  "private key: no such file",
  `It is new\nThe key must end with ${PEM("END", "")} here`,
  "basic authentication failed, and Bearer undefined",
  "x509: invalid basic constraints",
  "Basic information is missing.",
  "authorization: undefined, so nobody is there",
  "Cookie: null",
  "Authorization:\nHost: shop-1",
  "DB_PASSWORD=\nDB_HOST=db-1",
  'DB_PASSWORD="", DB_TOKEN= ',
  "token=null user=ada-1",
  "using password=true",
  "if (token === undefined) {",
  "invalid token: 401 Unauthorized",
  '{"password":null,"token": undefined, "secret":None}',
  "Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON",
  "syntax error near unexpected token 'newline'",
  'imagePullSecrets: [{"name":"registry-1"}]',
  "Unable to retrieve some image pull secrets (registry-1)",
  "memory footprint: 512MB",
  "rootProject: shop-1",
  // What is about a secret, and does not have it.
  "secretName: tls-1",
  '"env":[{"name":"A","valueFrom":{"secretKeyRef":{"name":"db-1"}}}]',
  "POSTGRES_PASSWORD_FILE=/run/secrets/db-1",
  "token_type=bearer, tokenExpiry=3600, tokenizer=cl100k",
  '{"max_tokens":4096,"usage":{"prompt_tokens": 12000}}',
  'PWD=/app, {"OLDPWD":"/usr/src/app-1"}',
  // An address with a port, and no password.
  "GET /items?page=2&limit=100 200",
  "http://localhost:5173/@vite/client",
  '{"url":"http://localhost:3000","of":"shop@a.io"}',
  "/pay failed? The card is not valid",
  "TypeError: undefined is not an object (evaluating 'a.b')\n    at file:///src/index.ts:12:5",
  // A name or an ID, and no key.
  "commit 3f786850e387550fdab836ed7e6dc881de23001b",
  `nginx@sha256:${"9f".repeat(32)}`,
  `/var/lib/docker/containers/${"9f".repeat(32)}/log`,
  "trace_id=4bf92f3577b34da6a3ce929d0e0e4736",
  "user 6f0a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8 not found",
  "pod/orders-7c9f8d6b5-x2k4q and kube-api-access-7c9f8d6b5-x2k4q-7c9f8d6b5",
  "AbstractOAuth2TokenAuthenticationConverterTest",
  "findAllByIdInAndIsOnOrderByIdAsc",
  "org.shop.Http2ConnectionHandlerBuilderFactoryImpl.start",
  "/app/Services/Http2ConnectionHandlerBuilderFactory-Impl/index.js",
  "OAuth2AuthorizationRequest_clientId_userId_key",
  "arn:aws:lambda:eu-west-1:123456789012:function:shop-prod-OrdersFunction-1A2B3C4D5E6F",
  "/aws/lambda/ShopStack-OrdersHandler7A8B9C0D-xYz12AbC34dE",
  "shop-backup-2026-12-27T10-00-00Z",
  `RSA SHA256:${"aB3/xK9".repeat(6)}a, integrity sha512-${"aB3xK9+".repeat(12)}==`,
  `unique constraint "UQ_${"97672ac88f789774dd47f7c8be3"}"`,
])("what helps to find the reason stays: %s", (text) => {
  expect(hideSecrets(text)).toBe(text);
});

test.each([
  ["ada+x@example.co.uk from 203.0.113.7", "<email> from <ip>"],
  ["ada%40example.com", "<email>"],
  ["at 2001:db8:0:1:2:3:4:5 and 2001:db8::1", "at <ip> and <ip>"],
  ["sms to +491701234567", "sms to <phone>"],
  ['{"phone":"491701234567"}', '{"phone":<hidden>}'],
])("hidePrivate also hides who somebody is: %s", (text, shown) => {
  expect(hidePrivate(text)).toBe(shown);
  expect(hideSecrets(text)).toBe(text);
});

test.each([
  "at 2026-12-27T10:00:20.000Z in 12:30:45",
  "listening on 0.0.0.0:3000, http://127.0.0.1:3000",
  "node_modules/.pnpm/effect@4.2.2/node_modules/@nestjs/core@10.3.0-beta.1",
])("hidePrivate keeps a time and a version: %s", (text) => {
  expect(hidePrivate(text)).toBe(text);
});

test.each([
  "token",
  "token ",
  "--token ",
  'secret"',
  "secret='",
  "password: \\",
  'cookie:"\\',
  "token=[",
  'token=["a",',
  "password:\n",
  "image pull ",
  "password===",
  "secrets: 1",
  "pwd//",
  "cookies:{",
  "sha256:",
  "?a=1",
  "//:",
  "//a:",
  "?a=",
  "a@",
  "a%40",
  "a@a.",
  "1:",
  "1.",
  "+1",
  "aA1-",
  "aA1",
  "eyJ",
  "\u001B[",
  "\u001B]8;;",
  "Bearer ",
  "cookie: ",
  `-----BEGIN PRIVATE ${"KEY"}`,
  PEM("END", "\n"),
  `${"aB3/".repeat(16)}\n`,
  `a ${"aB3/".repeat(16)}\nb\n`,
  "a a a a\n",
  "\\",
  "'",
  '"',
  " ",
  "x\n",
])("a long text that somebody made for this is fast: %j", (part) => {
  // A fast rule needs about a second for all of this, and one that reads the same part again and again far more.
  const text = part.repeat(250_000 / part.length);
  const start = performance.now();
  // Each of them is also after the start of a value in quotes, and of a list.
  for (const before of ["", 'token="', "token=[", "token"]) {
    hidePrivate(before + text);
  }
  endOfLog({ lines: 100, characters: 8000 }).read(text);
  expect(performance.now() - start).toBeLessThan(4000);
});

/** What a program gives of a log, if somebody asks it for not more than this. */
const given = (
  text: string,
  { lines, bytes }: { lines: number; bytes: number },
) =>
  Buffer.from(
    text
      .split(/(?<=\n)/u)
      .slice(-lines)
      .join(""),
  )
    .subarray(-bytes)
    .toString();

test("the end of a log has no rest of a key, no matter where the key starts", () => {
  const key = `${PEM("BEGIN", `\n${"n0body\n".repeat(50)}`)}${PEM("END", "\n")}`;
  const secrets = [
    `${key}${key}`,
    `TOKEN=${"n0body".repeat(3000)}\n`,
    `cookies: {\n${"  a: 'n0body',\n".repeat(60)}}\n`,
  ];
  const { ask, read } = endOfLog({ lines: 20, characters: 1000 });
  for (const secret of secrets) {
    for (let after = 0; after < 130; after += 1) {
      const text = `old\n${secret}${secret}${"ä refused\n".repeat(after)}end`;
      const { log, truncated } = read(given(text, ask));
      expect(log).not.toContain("n0body");
      expect(log).toEndWith(after === 0 ? "end" : "ä refused\nend");
      expect(log.split("\n").length).toBeLessThanOrEqual(20);
      expect(truncated).toBe(true);
    }
  }
});

test.each([
  ["", "", false],
  ["a\nb\n", "a\nb\n", false],
  ["a\nb\nc\n", "b\nc\n", true],
  ["a\nPASSWORD=n0body", "a\nPASSWORD=<hidden>", false],
  ["a".repeat(100), "a".repeat(100), false],
  ["a".repeat(101), "a".repeat(100), true],
  // One line that is much longer, and one with what is no whole character at the start.
  ["a".repeat(50_000), "a".repeat(100), true],
  [`${"😀".repeat(9000)}a`, `\uFFFD${"😀".repeat(49)}a`, true],
  ["語".repeat(20_000), "語".repeat(100), true],
])(
  "the end of a log says if there is more before it: %#",
  (text, log, truncated) => {
    const { ask, read } = endOfLog({ lines: 2, characters: 100 });
    expect(read(given(text, ask))).toEqual({ log, truncated });
  },
);

test("without a limit, the end of a log is all of it", () => {
  const text = "a\n".repeat(20_000);
  expect(endOfLog({}).read(text)).toEqual({ log: text, truncated: false });
  expect(endOfLog({ characters: 4 }).read(text).log).toBe("a\na\n");
  expect(endOfLog({ lines: 1 }).read(text).log).toBe("a\n");
});

/** All parts of these texts that have 8 characters. */
const partsOf = (...texts: ReadonlyArray<string>) =>
  new Set(
    texts.flatMap((text) =>
      Array.from({ length: text.length - 7 }, (_, at) =>
        text.slice(at, at + 8),
      ),
    ),
  );

test("the extra part can end at each place in a log, and what comes after it is there, but no part of a secret", () => {
  const token = `eyJ${bodyOf("a", 1).join("")}.${bodyOf("b", 1).join("")}`;
  const words = "horse staple\nbattery correct\n\nsomething=else 'mountain'";
  const password = bodyOf("c", 1).join("");
  const normal = ["one: ready", "two: ready", "three: ready", "FATAL: db down"];
  const log = [
    normal[0],
    keyOf("key", 26),
    normal[1],
    `with ${token} for ada`,
    `DB_PASSWORD="${words}" for ada`,
    normal[2],
    `postgres://ada:${password}@db.a.io/shop is lost`,
    normal[3],
    "",
  ].join("\n");
  const secret = partsOf(...bodyOf("key", 26), token, words, password);
  const old = `${"x: old. ".repeat(100)}\n`.repeat(10);
  for (let border = 0; border < log.length - 1; border += 1) {
    const text = old.slice(border - 8000) + log;
    // It is one character too long, so the first 8000 are the extra part.
    const end = endOfLog({ characters: text.length - 8001 }).read(text);
    const found = [...partsOf(end.log)].filter((part) => secret.has(part));
    const lost = normal.filter(
      (line) => log.indexOf(line) > border && !end.log.includes(line),
    );
    expect({ border, found, lost, truncated: end.truncated }).toEqual({
      border,
      found: [],
      lost: [],
      truncated: true,
    });
    expect(end.log).not.toContain("old");
  }
});

test.each(["", "[pod/web-1/app] ", "2026-12-27T10:00:01+0100 lab web[12]: "])(
  "the end of a log has no rest of a key that is longer than the extra part: %j",
  (before) => {
    const all = [...keyOf("long", 400).split("\n"), "FATAL: db down", "bye"];
    const text = all.map((line) => `${before}${line}\n`).join("");
    const secret = partsOf(...bodyOf("long", 400));
    for (let lines = 2; lines < 40; lines += 1) {
      const end = endOfLog({ lines, characters: 8000 });
      const { log, truncated } = end.read(given(text, end.ask));
      expect([...partsOf(log)].filter((part) => secret.has(part))).toEqual([]);
      expect(log).toEndWith(`${before}FATAL: db down\n${before}bye\n`);
      expect(truncated).toBe(true);
    }
    // The text can start at each place in a line.
    for (let from = 10_000; from < 10_130; from += 1) {
      const { log } = endOfLog({ characters: 500 }).read(text.slice(from));
      expect([...partsOf(log)].filter((part) => secret.has(part))).toEqual([]);
      expect(log).toEndWith(`${before}FATAL: db down\n${before}bye\n`);
    }
  },
);
