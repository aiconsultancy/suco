import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createSocket } from "node:dgram";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createSecureServer } from "node:http2";
import { connect, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect, Fiber, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { Catalogue } from "suco/catalogue";
import { RunLog } from "suco/runs";
import { readWorkflow, workflowAbility } from "suco/workflows";
import { CheckWebsite } from "../abilities/network/check-website/contract.ts";
import { addFor } from "./fixtures/add.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);

const encodeName = (name: string) => {
  const parts = name.replace(/\.$/u, "").split(".").filter(Boolean);
  return Buffer.concat([
    ...parts.map((part) =>
      Buffer.concat([Buffer.from([part.length]), Buffer.from(part, "ascii")]),
    ),
    Buffer.from([0]),
  ]);
};

const readName = (message: Buffer, offset: number) => {
  const labels: Array<string> = [];
  let pos = offset;
  while (pos < message.length) {
    const length = message[pos] ?? 0;
    pos += 1;
    if (length === 0) {
      break;
    }
    labels.push(message.subarray(pos, pos + length).toString("ascii"));
    pos += length;
  }
  return { name: labels.join("."), next: pos };
};

const makeRr = (name: Buffer, type: number, rdata: Buffer) => {
  const head = Buffer.alloc(10);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(1, 2);
  head.writeUInt32BE(60, 4);
  head.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([name, head, rdata]);
};

const startDnsEmulator = () =>
  new Promise<{ readonly server: string; readonly close: () => void }>(
    (resolve) => {
      const socket = createSocket("udp4");
      socket.on("message", (msg, rinfo) => {
        const question = readName(msg, 12);
        const qtype = msg.readUInt16BE(question.next);
        const qbytes = msg.subarray(12, question.next + 4);
        const nameBuf = encodeName(question.name);

        let rcode = 0;
        const answers: Array<Buffer> = [];
        if (question.name === "gone.example") {
          rcode = 3;
        } else if (question.name === "partial.example") {
          if (qtype === 1) {
            answers.push(makeRr(nameBuf, 1, Buffer.from([192, 0, 2, 11])));
          } else if (qtype === 16) {
            rcode = 2;
          }
        } else if (question.name === "xn--mnchen-3ya.example") {
          if (qtype === 1) {
            answers.push(makeRr(nameBuf, 1, Buffer.from([192, 0, 2, 22])));
          }
        } else if (question.name === "many.example") {
          if (qtype === 1) {
            for (let i = 1; i <= 110; i += 1) {
              answers.push(makeRr(nameBuf, 1, Buffer.from([192, 0, 2, i])));
            }
          }
        } else if (question.name === "app.example") {
          if (qtype === 1) {
            answers.push(makeRr(nameBuf, 1, Buffer.from([192, 0, 2, 10])));
          } else if (qtype === 28) {
            answers.push(
              makeRr(
                nameBuf,
                28,
                Buffer.from("20010db8000000000000000000000001", "hex"),
              ),
            );
          } else if (qtype === 5) {
            answers.push(makeRr(nameBuf, 5, encodeName("target.example")));
          } else if (qtype === 15) {
            const p20 = Buffer.alloc(2);
            p20.writeUInt16BE(20, 0);
            const p10 = Buffer.alloc(2);
            p10.writeUInt16BE(10, 0);
            answers.push(
              makeRr(
                nameBuf,
                15,
                Buffer.concat([p20, encodeName("backup.mail.example")]),
              ),
            );
            answers.push(
              makeRr(
                nameBuf,
                15,
                Buffer.concat([p10, encodeName("primary.mail.example")]),
              ),
            );
          } else if (qtype === 16) {
            const c1 = Buffer.from("v=spf1 ");
            const c2 = Buffer.from("-all");
            answers.push(
              makeRr(
                nameBuf,
                16,
                Buffer.concat([
                  Buffer.from([c1.length]),
                  c1,
                  Buffer.from([c2.length]),
                  c2,
                ]),
              ),
            );
          } else if (qtype === 2) {
            answers.push(makeRr(nameBuf, 2, encodeName("ns1.example")));
          } else if (qtype === 257) {
            const tag = Buffer.from("issue");
            const val = Buffer.from("letsencrypt.org");
            answers.push(
              makeRr(
                nameBuf,
                257,
                Buffer.concat([Buffer.from([128, tag.length]), tag, val]),
              ),
            );
          }
        }
        const header = Buffer.alloc(12);
        msg.copy(header, 0, 0, 2);
        header.writeUInt16BE(0x8180 | rcode, 2);
        header.writeUInt16BE(1, 4);
        header.writeUInt16BE(answers.length, 6);
        socket.send(
          Buffer.concat([header, qbytes, ...answers]),
          rinfo.port,
          rinfo.address,
        );
      });
      socket.bind(0, "127.0.0.1", () => {
        const address = socket.address();
        resolve({
          server: `127.0.0.1:${String(address.port)}`,
          close: () => socket.close(),
        });
      });
    },
  );

let home = "";
let dnsServer = "";
let closeDns: () => void = () => {};
let openPort = 0;
let closedPort = 0;
let closeTcp: () => void = () => {};
let httpPort = 0;
let stopHttp: () => void = () => {};
let tlsPort = 0;
let stopTls: () => void = () => {};
let certPath = "";
let mismatchTlsPort = 0;
let stopMismatchTls: () => void = () => {};
let h2Port = 0;
let closeH2: () => void = () => {};
let streamCancelled = false;

const runAbility = (
  name: string,
  input: Readonly<Record<string, unknown>>,
  extraEnv: Readonly<Record<string, string>> = {},
) => {
  const proc = Bun.spawn(
    [process.execPath, MAIN, "run", name, "--input", "-"],
    {
      cwd: home,
      env: {
        PATH: process.env["PATH"] ?? "",
        HOME: home,
        SUCO_DATA: "memory",
        ...extraEnv,
      },
      stdin: new TextEncoder().encode(JSON.stringify(input)),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  return Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]).then(([stdout, stderr, exitCode]) => {
    const output: unknown = JSON.parse(exitCode === 0 ? stdout : stderr);
    return { exitCode, output };
  });
};

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "suco-network-"));
  addFor(home, "network");

  const dns = await startDnsEmulator();
  dnsServer = dns.server;
  closeDns = dns.close;

  const tcp = createTcpServer((sock) => sock.end());
  await new Promise<void>((resolve) => tcp.listen(0, "127.0.0.1", resolve));
  const tcpAddress = tcp.address();
  openPort =
    typeof tcpAddress === "object" && tcpAddress !== null ? tcpAddress.port : 0;
  closeTcp = () => tcp.close();

  const tempTcp = createTcpServer();
  await new Promise<void>((resolve) => tempTcp.listen(0, "127.0.0.1", resolve));
  const tempAddress = tempTcp.address();
  closedPort =
    typeof tempAddress === "object" && tempAddress !== null
      ? tempAddress.port
      : 0;
  await new Promise<void>((resolve) => tempTcp.close(() => resolve()));

  const httpServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/ok") {
        return new Response("hello", { status: 200 });
      }
      if (url.pathname === "/stream") {
        const stream = new ReadableStream({
          start() {},
          cancel() {
            streamCancelled = true;
          },
        });
        return new Response(stream, { status: 200 });
      }
      if (url.pathname === "/to") {
        const location = url.search.slice(1);
        return new Response("", { status: 302, headers: { location } });
      }
      if (url.pathname === "/r1") {
        return new Response("", { status: 301, headers: { location: "/r2" } });
      }
      if (url.pathname === "/r2") {
        return new Response("", { status: 302, headers: { location: "/ok" } });
      }
      if (url.pathname.startsWith("/loop/")) {
        const next = Number(url.pathname.slice(6)) + 1;
        return new Response("", {
          status: 302,
          headers: { location: `/loop/${String(next)}` },
        });
      }
      if (url.pathname === "/down") {
        return new Response("error", { status: 503 });
      }
      if (url.pathname === "/bad-proto") {
        return new Response("", {
          status: 302,
          headers: { location: "file:///etc/passwd" },
        });
      }
      return new Response("missing", { status: 404 });
    },
  });
  httpPort = httpServer.port ?? 0;
  stopHttp = () => {
    void httpServer.stop(true);
  };

  certPath = join(home, "cert.pem");
  const keyPath = join(home, "key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "30",
      "-nodes",
      "-subj",
      "/CN=127.0.0.1/O=Test CA",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
    ],
    { stdio: "pipe" },
  );
  const tlsServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    tls: { key: readFileSync(keyPath), cert: readFileSync(certPath) },
    fetch() {
      return new Response("secure", { status: 200 });
    },
  });
  tlsPort = tlsServer.port ?? 0;
  stopTls = () => {
    void tlsServer.stop(true);
  };

  const mismatchCert = join(home, "mismatch-cert.pem");
  const mismatchKey = join(home, "mismatch-key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-keyout",
      mismatchKey,
      "-out",
      mismatchCert,
      "-days",
      "15",
      "-nodes",
      "-subj",
      "/CN=other.example/O=Other CA",
      "-addext",
      "subjectAltName=DNS:other.example",
    ],
    { stdio: "pipe" },
  );
  const mismatchServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    tls: { key: readFileSync(mismatchKey), cert: readFileSync(mismatchCert) },
    fetch() {
      return new Response("wrong host", { status: 200 });
    },
  });
  mismatchTlsPort = mismatchServer.port ?? 0;
  stopMismatchTls = () => {
    void mismatchServer.stop(true);
  };

  const h2 = createSecureServer({
    key: readFileSync(keyPath),
    cert: readFileSync(certPath),
    allowHTTP1: false,
  });
  h2.on("stream", (stream) => {
    stream.end("h2");
  });
  await new Promise<void>((resolve) => h2.listen(0, "127.0.0.1", resolve));
  const h2Addr = h2.address();
  h2Port = typeof h2Addr === "object" && h2Addr !== null ? h2Addr.port : 0;
  closeH2 = () => h2.close();
});

afterAll(() => {
  closeDns();
  closeTcp();
  stopHttp();
  stopTls();
  stopMismatchTls();
  closeH2();
  rmSync(home, { recursive: true, force: true });
});

const lookUp = async (input: Readonly<Record<string, unknown>>) =>
  (await runAbility("lookup-dns", { server: dnsServer, ...input })).output;

test("lookup-dns gives the records of each type as a text", async () => {
  expect(await lookUp({ domain: "app.example" })).toEqual({
    records: [
      { type: "A", values: ["192.0.2.10"], more: false },
      { type: "AAAA", values: ["2001:db8::1"], more: false },
      { type: "CNAME", values: ["target.example"], more: false },
      {
        type: "MX",
        values: ["10 primary.mail.example", "20 backup.mail.example"],
        more: false,
      },
      { type: "TXT", values: ["v=spf1 -all"], more: false },
      { type: "NS", values: ["ns1.example"], more: false },
      { type: "CAA", values: ["128 issue letsencrypt.org"], more: false },
    ],
  });
  expect(await lookUp({ domain: "münchen.example", types: ["A"] })).toEqual({
    records: [{ type: "A", values: ["192.0.2.22"], more: false }],
  });
  const many = await lookUp({ domain: "many.example", types: ["A", "A"] });
  expect(many).toEqual({
    records: [
      {
        type: "A",
        values: Array.from(
          { length: 50 },
          (_, i) => `192.0.2.${String(i + 1)}`,
        ),
        more: true,
      },
    ],
  });
}, 60_000);

test("lookup-dns tells no record from no answer", async () => {
  expect(
    await lookUp({ domain: "partial.example", types: ["A", "AAAA", "TXT"] }),
  ).toEqual({
    records: [
      { type: "A", values: ["192.0.2.11"], more: false },
      { type: "AAAA", values: [], more: false },
      {
        type: "TXT",
        values: null,
        more: false,
        problem: expect.stringContaining("ESERVFAIL"),
      },
    ],
  });
  expect(await lookUp({ domain: "gone.example", types: ["A"] })).toEqual({
    records: [{ type: "A", values: [], more: false }],
  });
  const silent = createSocket("udp4");
  await new Promise<void>((resolve) => silent.bind(0, "127.0.0.1", resolve));
  // The name of the error is in the name, and means nothing there.
  expect(
    await lookUp({
      domain: "enotfound.example",
      types: ["A"],
      server: `127.0.0.1:${String(silent.address().port)}`,
    }),
  ).toMatchObject({
    records: [{ values: null, problem: expect.stringContaining("ETIMEOUT") }],
  });
  silent.close();
  expect(await lookUp({ domain: "a..b", types: ["A"] })).toMatchObject({
    records: [{ values: null, problem: expect.stringContaining("EBADNAME") }],
  });
  for (const [input, reason] of [
    [{ domain: "a b" }, "a b is no name"],
    [{ domain: "a.example", server: "dns.example" }, "Invalid IP address"],
  ] as const) {
    expect(await lookUp(input)).toMatchObject({
      error: {
        _tag: "DnsLookupFailed",
        reason: expect.stringContaining(reason),
      },
    });
  }
}, 60_000);

test("check-tcp-ports tells a refused port from one without an answer", async () => {
  const check = async (host: string, ports: ReadonlyArray<number>) =>
    (await runAbility("check-tcp-ports", { host, ports })).output;
  expect(await check("127.0.0.1", [openPort, closedPort, openPort])).toEqual({
    open: [openPort],
    closed: [closedPort],
    noAnswer: [],
  });
  // Nobody has this address: https://www.rfc-editor.org/rfc/rfc5737.
  expect(await check("192.0.2.1", [81])).toEqual({
    open: [],
    closed: [],
    noAnswer: [81],
  });
  expect(await check("nonexistent.example.invalid", [80])).toMatchObject({
    error: { _tag: "HostNotFound", host: "nonexistent.example.invalid" },
  });
  const tooMany = Array.from({ length: 21 }, (_, i) => i + 1);
  expect(await check("127.0.0.1", tooMany)).toMatchObject({
    _tag: "InvalidAbilityInput",
  });
}, 60_000);

const visit = async (url: string, env = {}) =>
  (await runAbility("check-website", { url }, env)).output;

test("wait-for-website returns the first good answer", async () => {
  const base = `http://127.0.0.1:${String(httpPort)}`;
  expect(await runAbility("wait-for-website", { url: `${base}/r2` })).toEqual({
    exitCode: 0,
    output: {
      status: 200,
      redirects: [`${base}/ok`],
      durationMs: expect.any(Number),
      certificate: null,
    },
  });
});

test("wait-for-website does not wait for an address that can never be good", async () => {
  for (const url of ["https://user:secret@example.com", "https:///path"]) {
    expect(
      (await runAbility("wait-for-website", { url })).output,
    ).toMatchObject({ _tag: "InvalidAbilityInput" });
  }
});

test("wait-for-website checks again after ten seconds", () =>
  Effect.gen(function* () {
    const file = Bun.file(
      new URL(
        "../abilities/network/wait-for-website/workflow.yaml",
        import.meta.url,
      ),
    );
    const text = yield* Effect.promise(() => file.text());
    const calls = yield* Ref.make(0);
    const probe = CheckWebsite.implement(
      Effect.succeed(() =>
        Ref.getAndUpdate(calls, (count) => count + 1).pipe(
          Effect.map((count) => ({
            ok: count > 0,
            // It answers the first time too, but a browser refuses its certificate.
            status: 200,
            durationMs: 0,
            redirects: [],
            certificate: null,
          })),
        ),
      ),
    );
    const workflow = yield* workflowAbility(
      "wait-for-website",
      yield* readWorkflow(text, "yaml"),
      [probe],
    );
    const layer = Catalogue.layer([probe, workflow]).pipe(
      Layer.provide(RunLog.layerNoop),
    );
    const fiber = yield* Catalogue.use(({ get }) =>
      get("wait-for-website"),
    ).pipe(
      Effect.flatMap(({ invoke }) => invoke({ url: "http://example.com" })),
      Effect.provide(layer),
      Effect.forkChild,
    );
    yield* TestClock.adjust("9 seconds");
    expect(yield* Ref.get(calls)).toBe(1);
    expect(fiber.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("1 second");
    expect(fiber.pollUnsafe()).toBeDefined();
    expect(yield* Fiber.join(fiber)).toMatchObject({ status: 200 });
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

test("check-website follows redirects, reads no body, and sends no user", async () => {
  const base = `http://127.0.0.1:${String(httpPort)}`;
  expect(await visit(`${base}/stream`)).toMatchObject({
    ok: true,
    status: 200,
  });
  expect(streamCancelled).toBe(true);
  expect(await visit(`${base}/r1`)).toEqual({
    ok: true,
    status: 200,
    redirects: [`${base}/r2`, `${base}/ok`],
    durationMs: expect.any(Number),
    certificate: null,
  });
  expect(await visit(`${base}/down`)).toMatchObject({ ok: false, status: 503 });
  const gone = `http://127.0.0.1:${String(closedPort)}/`;
  for (const [url, problem, redirects] of [
    [gone, "Unable to connect", []],
    [`${base}/to?${gone}`, "Unable to connect", [gone]],
    ["http://nonexistent.example.invalid", "ENOTFOUND", []],
    [`${base}/loop/0`, "more than 10 redirects", expect.any(Array)],
    [`${base}/bad-proto`, "does not ask file:", []],
    [`http://me:secret@127.0.0.1:${String(httpPort)}`, "or a password", []],
    [`${base}/to?http://me:secret@127.0.0.1`, "or a password", []],
  ] as const) {
    expect(await visit(url)).toMatchObject({
      ok: false,
      status: null,
      redirects,
      problem: expect.stringContaining(problem),
    });
  }
}, 60_000);

test("check-website gives the certificate, and is not ok if a browser refuses it", async () => {
  const at = (port: number) => `https://127.0.0.1:${String(port)}/`;
  const trusted = { NODE_EXTRA_CA_CERTS: certPath };
  expect(await visit(at(tlsPort), trusted)).toEqual({
    ok: true,
    status: 200,
    redirects: [],
    durationMs: expect.any(Number),
    certificate: {
      names: ["localhost", "127.0.0.1"],
      issuer: "CN=127.0.0.1, O=Test CA",
      ends: expect.stringMatching(/^\d{4}-\d\d-\d\dT/u),
      daysLeft: 29,
    },
  });
  expect(await visit(at(tlsPort))).toMatchObject({
    ok: false,
    status: 200,
    certificate: { problem: "DEPTH_ZERO_SELF_SIGNED_CERT" },
  });
  expect(
    await visit(at(mismatchTlsPort), {
      NODE_EXTRA_CA_CERTS: join(home, "mismatch-cert.pem"),
    }),
  ).toMatchObject({
    ok: false,
    status: 200,
    certificate: {
      names: ["other.example"],
      problem: "ERR_TLS_CERT_ALTNAME_INVALID",
    },
  });
  // This one speaks only HTTP/2, so Suco gets no status, but the certificate.
  expect(await visit(at(h2Port), trusted)).toMatchObject({
    ok: false,
    status: null,
    problem: expect.stringContaining("TLS handshake"),
  });
  const mail = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    tls: { key: Bun.file(join(home, "key.pem")), cert: Bun.file(certPath) },
    socket: {
      open: (socket) => {
        socket.write("220 mail.example ESMTP\r\n");
      },
      data: () => {},
    },
  });
  expect(await visit(at(mail.port), trusted)).toMatchObject({
    ok: false,
    status: null,
    certificate: { names: ["localhost", "127.0.0.1"], daysLeft: 29 },
    problem: expect.any(String),
  });
  mail.stop(true);
}, 60_000);

test("check-website is not ok if a browser refuses the certificate before a redirect", async () => {
  const wrong = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: {
      key: Bun.file(join(home, "mismatch-key.pem")),
      cert: Bun.file(join(home, "mismatch-cert.pem")),
    },
    fetch: () => Response.redirect(`https://127.0.0.1:${String(tlsPort)}/`),
  });
  expect(
    await visit(`https://127.0.0.1:${String(wrong.port)}/`, {
      NODE_EXTRA_CA_CERTS: certPath,
    }),
  ).toMatchObject({
    ok: false,
    status: 200,
    redirects: [`https://127.0.0.1:${String(tlsPort)}/`],
    certificate: { names: ["other.example"], problem: expect.any(String) },
  });
  await wrong.stop(true);
}, 60_000);

test("check-website does not wait for ever for a certificate", async () => {
  // Only the first connection gets an answer. After that, the server is silent.
  let connections = 0;
  const server = createTcpServer((socket) => {
    connections += 1;
    if (connections === 1) {
      const real = connect(tlsPort, "127.0.0.1");
      socket.pipe(real);
      real.pipe(socket);
      real.on("error", () => {});
    }
    socket.on("error", () => {});
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" ? (address?.port ?? 0) : 0);
    });
  });
  const start = Date.now();
  expect(await visit(`https://127.0.0.1:${String(port)}/`)).toMatchObject({
    ok: true,
    status: 200,
    certificate: null,
  });
  expect(Date.now() - start).toBeLessThan(20_000);
  server.close();
}, 40_000);
