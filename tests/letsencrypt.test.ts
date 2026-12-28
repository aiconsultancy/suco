import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as BunServices from "@effect/platform-bun/BunServices";
import { ConfigProvider, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { RunLog } from "suco/runs";
import { EnsureLetsencryptCertificate } from "../abilities/letsencrypt/ensure-letsencrypt-certificate/contract.ts";
import { EnsureLetsencryptCertificateImplementation } from "../abilities/letsencrypt/ensure-letsencrypt-certificate/run.ts";
import { addFor } from "./fixtures/add.ts";
import { CERTIFICATES } from "./fixtures/certificates.ts";
import { asProgram, runAbility } from "./fixtures/run.ts";

const TOKEN = "a-token-of-the-dns";
const KEY = "the private key";

interface World {
  readonly version: string;
  /** What Let's Encrypt gives, and what is wrong. */
  readonly certificate:
    | keyof typeof CERTIFICATES
    | "dies"
    | "nothing"
    | "waits";
  readonly isDue: boolean;
  readonly error: string;
  /** What it says before that. */
  readonly before: string;
}
/**
 * It does what `lego run` of version 5 does with these options: it gets a certificate if there is
 * none, if the names are others, or if the old one ends soon. https://go-acme.github.io/lego
 */
const LEGO = `#!${process.execPath}
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const dir = process.env.FAKES;
const world = JSON.parse(readFileSync(dir + "/world", "utf8"));
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("lego version " + world.version + " linux/amd64"); process.exit(); }
const { CLOUDFLARE_DNS_API_TOKEN: token } = process.env;
appendFileSync(dir + "/log", JSON.stringify({ args, token, folder: process.cwd() }) + "\\n");
const all = (name) => args.filter((arg) => arg.startsWith("--" + name + "=")).map((arg) => arg.slice(name.length + 3));
if (world.certificate === "dies") process.kill(process.pid, "SIGKILL");
if (world.certificate === "waits") await Bun.sleep(60_000);
if (world.error) {
  if (world.before) console.log(JSON.stringify({ level: "ERROR", msg: "Error", error: world.before }));
  console.log(JSON.stringify({ time: "2026-12-27T00:06:15Z", level: "ERROR", msg: "Error", error: world.error }));
  process.exit(1);
}
const folder = all("path")[0] + "/certificates";
const file = folder + "/" + all("cert.name")[0].replace("*", "_");
const names = JSON.stringify(all("domains"));
const old = existsSync(file + ".json") ? readFileSync(file + ".json", "utf8") : "";
if (world.certificate !== "nothing" && (world.isDue || old === "" || (args.includes("--force-cert-domains") && old !== names))) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(file + ".crt", readFileSync(dir + "/" + world.certificate, "utf8") + readFileSync(dir + "/ca", "utf8"));
  writeFileSync(file + ".issuer.crt", readFileSync(dir + "/ca"));
  writeFileSync(file + ".key", ${JSON.stringify(KEY)}, { mode: 0o644 });
  writeFileSync(file + ".json", names);
}
`;

const folder = mkdtempSync(join(tmpdir(), "suco-letsencrypt-"));
addFor(folder, "letsencrypt");
const write = (name: string, text: string) => {
  mkdirSync(dirname(join(folder, name)), { recursive: true });
  writeFileSync(join(folder, name), text);
};
const make = (change: Partial<World> = {}) => {
  const usual: World = {
    version: "5.10.3",
    certificate: "first",
    isDue: false,
    error: "",
    before: "",
  };
  write("world", JSON.stringify({ ...usual, ...change }));
};
const log = () => readFileSync(join(folder, "log"), "utf8");

beforeEach(() => {
  rmSync(join(folder, ".letsencrypt"), { recursive: true, force: true });
  write("bin/lego", LEGO);
  chmodSync(join(folder, "bin/lego"), 0o755);
  for (const [name, text] of Object.entries(CERTIFICATES)) {
    write(name, text);
  }
  write("log", "");
  make();
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

const run = async (
  name: string,
  input: unknown,
  env: Readonly<Record<string, string>> = {},
  suco?: typeof asProgram,
) => {
  const PATH = `${join(folder, "bin")}:${process.env["PATH"] ?? ""}`;
  const around = { folder, env: { PATH, FAKES: folder, ...env } };
  const { text, output } = await runAbility(name, input, around, suco);
  expect(`${text}${log()}`).not.toContain(KEY);
  return output;
};
const ensure = (input: unknown, env?: Readonly<Record<string, string>>) =>
  run("ensure-letsencrypt-certificate", input, env);
const read = (input: unknown) => run("read-letsencrypt-certificates", input);
const error = (tag: string, reason: string) => ({
  error: { _tag: tag, reason: expect.stringContaining(reason) },
});
const SHOP = { names: ["shop.example.com", "www.shop.example.com"] };
const DNS = {
  LETSENCRYPT_DNS: "cloudflare",
  LETSENCRYPT_DNS_TOKEN: TOKEN,
};

test("a certificate is made once, renewed if it ends soon, and its key is only for its owner", async () => {
  const place = join(folder, ".letsencrypt/staging");
  const file = join(place, "certificates/shop.example.com");
  const first = {
    file: `${file}.crt`,
    names: SHOP.names,
    issuer: "O=Let's Encrypt, CN=(STAGING) Example R1",
    ends: "2126-01-01T00:00:00.000Z",
    daysLeft: expect.any(Number),
    kind: "staging",
    key: `${file}.key`,
    changed: true,
  };
  expect(
    await run("ensure-letsencrypt-certificate", SHOP, {}, asProgram),
  ).toEqual(first);
  expect(statSync(`${file}.key`).mode & 0o777).toBe(0o600);
  expect(statSync(place).mode & 0o777).toBe(0o700);
  expect(await ensure(SHOP)).toEqual({ ...first, changed: false });

  make({ certificate: "second", isDue: true });
  expect(await ensure(SHOP)).toEqual({
    ...first,
    ends: "2126-01-02T00:00:00.000Z",
    changed: true,
  });
  make({ certificate: "first" });
  // The folder of the keys was there before, with other rights.
  chmodSync(place, 0o777);
  expect(await ensure({ names: ["shop.example.com"] })).toMatchObject({
    changed: true,
  });
  expect(statSync(place).mode & 0o777).toBe(0o700);
  const lines = log().trim().split("\n");
  expect(lines).toHaveLength(4);
  for (const line of lines) {
    // Without the first, it waits for an answer, and without the second, for some minutes.
    expect(line).toContain('"--accept-tos"');
    expect(line).toContain('"--no-random-sleep"');
  }
}, 60_000);

test("only production asks the real server, and a test never replaces its certificate", async () => {
  expect(await ensure({ ...SHOP, production: true })).toMatchObject({
    kind: "production",
    file: join(
      folder,
      ".letsencrypt/production/certificates/shop.example.com.crt",
    ),
  });
  expect(log()).toContain(
    '"--server=https://acme-v02.api.letsencrypt.org/directory"',
  );
  write("log", "");
  make({ certificate: "second" });
  await ensure(SHOP);
  expect(log()).toContain(
    '"--server=https://acme-staging-v02.api.letsencrypt.org/directory"',
  );
  expect(await ensure({ ...SHOP, production: true })).toMatchObject({
    ends: "2126-01-01T00:00:00.000Z",
    changed: false,
  });

  // Another server gets a folder of its own, also if it plays production.
  write("log", "");
  const other = { LETSENCRYPT_URL: "https://localhost:14000/dir" };
  expect(await ensure({ ...SHOP, production: true }, other)).toMatchObject({
    kind: "other",
    file: join(folder, ".letsencrypt/other/certificates/shop.example.com.crt"),
    changed: true,
  });
  expect(log()).toContain('"--server=https://localhost:14000/dir"');
}, 60_000);

test("the names are shown with the DNS, a web server or this computer", async () => {
  const lastArgs = () => {
    const [line = ""] = log().trim().split("\n").slice(-1);
    const parsed: { args: ReadonlyArray<string>; token?: string } =
      JSON.parse(line);
    return { args: parsed.args.slice(-2), token: parsed.token };
  };
  await ensure({ names: ["shop.example.com"] });
  expect(lastArgs()).toEqual({
    args: ["--domains=shop.example.com", "--http"],
    token: undefined,
  });
  mkdirSync(join(folder, "web"), { recursive: true });
  chmodSync(join(folder, "web"), 0o755);
  await ensure({ names: ["shop.example.com"], webroot: "web" }, DNS);
  expect(lastArgs()).toEqual({
    args: ["--http", `--http.webroot=${join(folder, "web")}`],
    token: undefined,
  });
  make({ certificate: "wildcard" });
  expect(
    await ensure({ names: ["*.example.com", "example.com"] }, DNS),
  ).toMatchObject({
    file: join(folder, ".letsencrypt/staging/certificates/_.example.com.crt"),
    names: ["*.example.com", "example.com", "192.0.2.1"],
  });
  expect(lastArgs()).toEqual({
    args: ["--domains=example.com", "--dns=cloudflare"],
    token: TOKEN,
  });
}, 60_000);

test("nothing starts if something is missing or not right", async () => {
  const all = { names: ["*.example.com"] };
  mkdirSync(join(folder, "open"), { recursive: true });
  chmodSync(join(folder, "open"), 0o757);
  for (const [input, env, reason] of [
    [all, {}, "needs your DNS"],
    [{ ...all, webroot: "web" }, DNS, "needs your DNS"],
    [all, { ...DNS, LETSENCRYPT_DNS: "constructor" }, "It can be bunny, clo"],
    [SHOP, { LETSENCRYPT_FOLDER: "~/keys" }, "must be an absolute path"],
    [SHOP, { PATH: "/nowhere" }, "Install lego 5"],
    [{ ...SHOP, webroot: "open" }, {}, "everybody can write to it"],
    [{ ...SHOP, webroot: "world" }, {}, "is no folder"],
    [{ ...SHOP, webroot: "gone" }, {}, "gone"],
  ] as const) {
    expect(await ensure(input, env)).toMatchObject(
      error("LetsencryptFailed", reason),
    );
  }
  expect(await ensure(all, { LETSENCRYPT_DNS: "cloudflare" })).toMatchObject(
    error("SecretMissing", "LETSENCRYPT_DNS_TOKEN is not set"),
  );
  make({ version: "4.35.2" });
  expect(await ensure(SHOP)).toMatchObject(
    error("LetsencryptFailed", "needs lego 5 or later, and not lego version 4"),
  );
  const long = `${"a.".repeat(125)}example`;
  for (const names of [
    ["../a.b"],
    ["-x.example.com"],
    ["Shop.example.com"],
    ["a/b.c"],
    ["a.b/../../c"],
    ["192.0.2.1"],
    ["shop.example.1com"],
    ["shop.example.com-"],
    [long],
    [],
    // With this, it would make a new certificate each time.
    ["shop.example.com", "www.shop.example.com", "shop.example.com"],
  ]) {
    expect(await ensure({ names })).toMatchObject({
      _tag: "InvalidAbilityInput",
    });
  }
  expect(log()).toBe("");
  expect(existsSync(join(folder, ".letsencrypt"))).toBe(false);
}, 60_000);

test("an error says if there can be a certificate, and has no token", async () => {
  const acme = (path: string) =>
    `acme: error: 429 :: POST :: https://acme-v02.api.letsencrypt.org/acme/${path} :: urn:ietf:params:acme:error:rateLimited :: too many`;
  for (const reason of [
    "registration: set up client: new client: get directory at 'https://x'",
    "obtain certificate: set up client: setup challenges: HTTP challenge",
    "obtain certificate: resolver: one or more domains had a problem",
    `obtain certificate: ${acme("new-order")}`,
    'renew certificate: could not obtain the certificate for "a.b": resolver: x',
    `renew certificate: could not obtain the certificate for "a.b": ${acme("new-order")}`,
  ]) {
    make({ error: reason });
    expect(await ensure(SHOP)).toMatchObject(
      error("LetsencryptFailed", reason),
    );
  }
  for (const reason of [
    "obtain certificate: certificates: one or more domains had a problem",
    'renew certificate: could not obtain the certificate for "a.b": certificates: x',
    // It can say this while it waits for the certificate.
    `obtain certificate: ${acme("order/1/2")}`,
    `renew certificate: could not obtain the certificate for "a.b": ${acme("cert/1")}`,
    `obtain certificate: acme: error: 500 :: GET :: https://x :: a :: /new-order :: `,
    "something new",
  ]) {
    make({ error: reason });
    expect(await ensure(SHOP)).toMatchObject(
      error("LetsencryptUncertain", reason),
    );
  }
  const resolver = "obtain certificate: resolver: one or more";
  make({ before: resolver, error: "certificates: x" });
  expect(await ensure(SHOP)).toMatchObject(
    error("LetsencryptUncertain", "certificates: x"),
  );
  make({ before: "certificates: x", error: resolver });
  expect(await ensure(SHOP)).toMatchObject(
    error("LetsencryptFailed", resolver),
  );
  make({ error: `obtain certificate: resolver: Bearer ${TOKEN}` });
  // As a program, because only there nothing can be printed without a word.
  expect(
    await run("ensure-letsencrypt-certificate", SHOP, DNS, asProgram),
  ).toMatchObject(error("LetsencryptFailed", "Bearer <redacted>"));
  make({ certificate: "dies" });
  expect(await ensure(SHOP)).toMatchObject(error("LetsencryptUncertain", ""));
  make({ certificate: "nothing" });
  expect(await ensure(SHOP)).toMatchObject(
    error("LetsencryptUncertain", "shop.example.com.crt"),
  );
}, 60_000);

test("the certificates of a folder are read, but no key", async () => {
  write("tls/live/shop/fullchain.pem", CERTIFICATES.first + CERTIFICATES.ca);
  write("tls/live/shop/chain.pem", CERTIFICATES.ca);
  write(
    "tls/many.pem",
    `${CERTIFICATES.ca}${KEY}\n${CERTIFICATES.common}Bag: 1\r\n${CERTIFICATES.first}`,
  );
  // It has the first line of a second one, and no more.
  write("tls/half.pem", `${CERTIFICATES.first}-----BEGIN CERTIFICATE-----\n`);
  write("tls/large.pem", CERTIFICATES.first.padEnd(1_000_001));
  write("tls/limit.pem", CERTIFICATES.common.padEnd(1_000_000));
  for (const name of ["privkey", "key", "shop-key", "server_key", "a.key1"]) {
    write(`tls/live/shop/${name}.pem`, KEY);
  }
  const base64 = CERTIFICATES.second.replaceAll(/-----.*-----|\n/gu, "");
  writeFileSync(join(folder, "tls/der.CRT"), Buffer.from(base64, "base64"));
  write("tls/both.pem", `${KEY}\n${CERTIFICATES.wildcard}`);
  write("tls/.new/monkey.pem", CERTIFICATES.common);
  write("tls/old.cer", CERTIFICATES.ended);
  write("tls/broken.crt", KEY);
  write("tls/folder.crt/notes.txt", "");
  // Who reads this waits for ever.
  Bun.spawnSync(["mkfifo", join(folder, "tls/pipe.crt")]);
  const place = join(folder, "tls");
  for (const [to, name] of [
    ["/nowhere", "gone.crt"],
    ["self.crt", "self.crt"],
    ["..", "live/up"],
    ["loop", "loop"],
  ] as const) {
    rmSync(join(place, name), { force: true });
    symlinkSync(to, join(place, name));
  }
  const issuer = "O=Let's Encrypt, CN=(STAGING) Example R1";
  const found = await read({ folder: "tls" });
  const one = (file: string, ...names: ReadonlyArray<string>): unknown =>
    expect.objectContaining({ file: join(place, file), names });
  expect(found).toEqual({
    certificates: [
      {
        file: join(place, "old.cer"),
        names: ["old.example.com"],
        issuer,
        ends: "2020-04-01T00:00:00.000Z",
        daysLeft: Math.floor(
          (Date.parse("2020-04-01T00:00:00Z") - Date.now()) / 86_400_000,
        ),
      },
      one("live/shop/fullchain.pem", ...SHOP.names),
      one("many.pem", ...SHOP.names),
      one("der.CRT", ...SHOP.names),
      one("both.pem", "*.example.com", "example.com", "192.0.2.1"),
      one(".new/monkey.pem", "nas.example.com"),
      one("limit.pem", "nas.example.com"),
      one("many.pem", "nas.example.com"),
    ],
    found: 8,
    ofAuthorities: 3,
    more: false,
    unreadable: [
      expect.stringContaining("broken.crt"),
      expect.stringContaining("gone.crt"),
      `${join(place, "half.pem")} has no certificate, or a broken one`,
      `${join(place, "large.pem")} has more than 1 MB, so it was not read`,
      `${join(place, "live/up")} is a link to a folder: ask for it`,
      expect.stringContaining("loop"),
      expect.stringContaining("self.crt"),
    ],
  });

  expect(await read({})).toMatchObject(
    error("LetsencryptFailed", ".letsencrypt"),
  );
  await ensure(SHOP);
  expect(await read({})).toMatchObject({ found: 1, unreadable: [] });

  for (let index = 0; index < 200; index += 1) {
    write(`many/${String(index)}.crt`, CERTIFICATES.first);
  }
  const all = { certificates: { length: 200 }, found: 200, more: false };
  expect(await read({ folder: "many" })).toMatchObject(all);
  write("many/last.crt", CERTIFICATES.ended);
  expect(await read({ folder: "many" })).toMatchObject({
    certificates: { length: 200, 0: { names: ["old.example.com"] } },
    found: 201,
    more: true,
  });

  for (let index = 0; index < 201; index += 1) {
    write(`broken/${String(index)}.crt`, KEY);
  }
  expect(await read({ folder: "broken" })).toMatchObject({
    found: 0,
    more: true,
    unreadable: { length: 200 },
  });
}, 60_000);

test("a certificate that somebody made is there, though it is marked as that of an authority", async () => {
  write("home/nas.crt", CERTIFICATES.homemade);
  write("home/printer.crt", CERTIFICATES.homemadeNames);
  write("home/authority.crt", CERTIFICATES.ca);
  expect(await read({ folder: "home" })).toMatchObject({
    certificates: [{ names: ["nas.lan"] }, { names: ["printer", "192.0.2.7"] }],
    found: 2,
    ofAuthorities: 1,
  });
}, 60_000);

// Root can read each folder, also without the rights.
test.skipIf(process.getuid?.() === 0)(
  "what nobody can look at is named, as in the folders of certbot",
  async () => {
    const certbot = join(folder, "certbot");
    rmSync(certbot, { recursive: true, force: true });
    write("certbot/archive/shop/cert1.pem", CERTIFICATES.first);
    write("certbot/archive/shop/privkey1.pem", KEY);
    write("certbot/archive/shop/chain1.pem", CERTIFICATES.ca);
    write("certbot/live/README", "");
    mkdirSync(join(certbot, "live/shop"));
    for (const name of ["cert", "chain", "privkey"]) {
      symlinkSync(
        `../../archive/shop/${name}1.pem`,
        join(certbot, `live/shop/${name}.pem`),
      );
    }
    const file = join(certbot, "live/shop/cert.pem");
    const live = { folder: "certbot/live" };
    expect(await read(live)).toMatchObject({
      certificates: [{ file, names: SHOP.names }],
      found: 1,
      unreadable: [],
    });

    // The folder of the input can be a link itself.
    symlinkSync("live", join(certbot, "now"));
    expect(await read({ folder: "certbot/now" })).toMatchObject({ found: 1 });
    expect(await read({ folder: "certbot" })).toMatchObject({
      found: 2,
      unreadable: [`${join(certbot, "now")} is a link to a folder: ask for it`],
    });
    rmSync(join(certbot, "now"));

    const closed = (name: string): unknown =>
      expect.stringMatching(
        new RegExp(`^PermissionDenied.*${join(certbot, name)}\\)`, "u"),
      );
    try {
      chmodSync(join(certbot, "live"), 0o000);
      expect(await read({ folder: "certbot" })).toMatchObject({
        found: 1,
        unreadable: [closed("live")],
      });
      expect(await read(live)).toMatchObject({
        error: { _tag: "LetsencryptFailed", reason: closed("live") },
      });
      chmodSync(join(certbot, "live"), 0o755);
      // Two levels down.
      chmodSync(join(certbot, "live/shop"), 0o000);
      expect(await read({ folder: "certbot" })).toMatchObject({
        found: 1,
        unreadable: [closed("live/shop")],
      });
      chmodSync(join(certbot, "live/shop"), 0o755);
      chmodSync(join(certbot, "archive"), 0o000);
      expect(await read(live)).toMatchObject({
        found: 0,
        unreadable: [
          closed("live/shop/cert.pem"),
          closed("live/shop/chain.pem"),
        ],
      });
    } finally {
      chmodSync(join(certbot, "live"), 0o755);
      chmodSync(join(certbot, "live/shop"), 0o755);
      chmodSync(join(certbot, "archive"), 0o755);
    }
  },
  60_000,
);

test("a lego that does not end leaves the outcome unknown", () => {
  make({ certificate: "waits" });
  const before = process.env["PATH"];
  const beforeFakes = process.env["FAKES"];
  const waiting = Effect.gen(function* () {
    const ensureCertificate = yield* EnsureLetsencryptCertificate;
    const fiber = yield* ensureCertificate({ names: ["a.example.com"] }).pipe(
      Effect.flip,
      Effect.forkChild,
    );
    yield* Effect.promise(() => Bun.sleep(20)).pipe(
      Effect.repeat({ until: () => log() !== "" }),
    );
    yield* TestClock.adjust("15 minutes");
    expect(yield* Fiber.join(fiber)).toMatchObject({
      _tag: "LetsencryptUncertain",
      reason: expect.stringContaining("15 minutes"),
    });
  });
  process.env["PATH"] = `${join(folder, "bin")}:${before ?? ""}`;
  process.env["FAKES"] = folder;
  return Effect.runPromise(
    waiting.pipe(
      Effect.provide(
        EnsureLetsencryptCertificateImplementation.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              BunServices.layer,
              RunLog.layerNoop,
              TestClock.layer(),
              ConfigProvider.layer(
                ConfigProvider.fromEnv({
                  env: { LETSENCRYPT_FOLDER: join(folder, ".letsencrypt") },
                }),
              ),
            ),
          ),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          process.env["PATH"] = before;
          if (beforeFakes === undefined) {
            delete process.env["FAKES"];
          } else {
            process.env["FAKES"] = beforeFakes;
          }
        }),
      ),
    ),
  );
}, 60_000);
