import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { addFor } from "./fixtures/add.ts";
import type { World } from "./fixtures/browser.ts";

const pathOf = (file: string) => fileURLToPath(new URL(file, import.meta.url));
const MAIN = pathOf("../packages/cli/src/main.ts");
const SHOP = "http://shop.test";

const home = mkdtempSync(join(tmpdir(), "suco-br-"));
const bin = join(home, "bin");
/** What a browser started on the desktop. The test must not need the ability to keep it away. */
const started = join(home, "started");
const writeProgram = (file: string, script: string) => {
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
};
beforeAll(() => {
  addFor(home, "browser");
  mkdirSync(bin);
  for (const name of ["xdg-open", "xdg-email", "gio", "kde-open"]) {
    writeProgram(join(bin, name), `echo "${name} $*" >>'${started}'`);
  }
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

/** Read a page with a temporary folder of its own. */
const makeRead = (env: Readonly<Record<string, string>>) => {
  const temporary = mkdtempSync(join(home, "t"));
  const read = async (input: Readonly<Record<string, unknown>> = {}) => {
    const all = JSON.stringify({ url: `${SHOP}/`, ...input });
    const child = Bun.spawn(
      [process.execPath, MAIN, "run", "read-browser-page", "--input", all],
      {
        cwd: home,
        env: {
          PATH: `${bin}:${process.env["PATH"] ?? ""}`,
          DBUS_SESSION_BUS_ADDRESS: "disabled:",
          HOME: home,
          SUCO_DATA: "memory",
          TMPDIR: temporary,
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
  /** What stays there, without the pictures. */
  const left = () =>
    readdirSync(temporary).filter((name) => !name.startsWith("suco-page-"));
  return { read, left };
};
const failure = (reason: string) => ({
  error: { _tag: "BrowserFailed", reason: expect.stringContaining(reason) },
});

const Line = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown),
);
/** The imitation, in which this happens. */
const inWorld = (
  world: typeof World.Type,
  env: Readonly<Record<string, string>> = {},
) => {
  const folder = mkdtempSync(join(home, "world-"));
  const file = join(folder, "world.json");
  writeFileSync(file, JSON.stringify(world));
  const program = join(folder, "chrome");
  const fake = pathOf("fixtures/browser.ts");
  writeProgram(program, `exec '${process.execPath}' '${fake}' '${file}' "$@"`);
  /** How it was started, and the commands that it got. */
  const commands = () =>
    existsSync(`${file}.log`)
      ? readFileSync(`${file}.log`, "utf8")
          .trim()
          .split("\n")
          .map((line) => Schema.decodeSync(Line)(line))
      : [];
  return {
    ...makeRead({ CHROME_PATH: program, ...env }),
    commands,
    paramsOf: (method: string) =>
      commands()
        .filter((one) => one["method"] === method)
        .map(({ params }) => params),
  };
};

test.concurrent("a browser gets an empty profile and no port, and nothing of it stays", async () => {
  const secret = {
    GITHUB_TOKEN: "a-key",
    DISPLAY: ":none",
    WAYLAND_DISPLAY: "none",
    XDG_RUNTIME_DIR: home,
    XDG_CONFIG_HOME: home,
  };
  const { read, left, commands, paramsOf } = inWorld({}, secret);
  expect(await read()).toEqual({
    url: `${SHOP}/`,
    title: "Shop",
    status: 200,
    ready: true,
    text: "Hello",
    length: 5,
    truncated: false,
    log: [],
    more: false,
    frames: [],
    screenshots: [],
  });
  const [start] = commands();
  const args = String(start?.["args"]);
  const [, profile = ""] = /--user-data-dir=([^,]+)/u.exec(args) ?? [];
  expect(profile).toContain("/suco-");
  expect(start?.["env"]).toMatchObject({
    HOME: profile,
    // Without this, the browser can ask the desktop to start a program.
    DBUS_SESSION_BUS_ADDRESS: "disabled:",
    PATH: expect.stringContaining(bin),
  });
  for (const name of Object.keys(secret)) {
    expect(start?.["env"]).not.toHaveProperty(name);
  }
  expect(start?.["preferences"]).toContain('"url_blocklist":["*"]');
  expect(args).toContain("--remote-debugging-pipe");
  // Others can see the arguments, so the address is not there.
  expect(args).not.toMatch(/debugging-port|no-sandbox|shop/u);
  expect(paramsOf("Browser.setDownloadBehavior")).toEqual([
    { behavior: "deny" },
  ]);
  expect(paramsOf("Page.navigate")).toEqual([{ url: `${SHOP}/` }]);
  expect(left()).toEqual([]);
}, 60_000);

const request = (
  requestId: string,
  type: string,
  frameId = "F1",
  url = `${SHOP}/x`,
) => ({
  method: "Network.requestWillBeSent",
  params: { requestId, type, frameId, request: { url, method: "GET" } },
});
const finished = (requestId: string) => ({
  method: "Network.loadingFinished",
  params: { requestId },
});
/** Another page takes the place of the first one, and its document is still loading. */
const another = [
  request("G", "Document"),
  { method: "Runtime.executionContextsCleared", params: {} },
];
const said = (type: string, ...args: ReadonlyArray<unknown>) => ({
  method: "Runtime.consoleAPICalled",
  params: { type, args },
});
const failed = (level: string, text: string) => ({
  method: "Log.entryAdded",
  params: { entry: { source: "network", level, text, url: `${SHOP}/api` } },
});

test.concurrent("the log has what went wrong, and what the page wanted", async () => {
  const error = { type: "object", description: "Error: x" };
  const { read } = inWorld({
    onOpen: [
      request("A", "Document"),
      finished("A"),
      request("1.1", "Fetch"),
      { method: "Network.loadingFailed", params: { requestId: "1.1" } },
      // These have come, or are gone.
      request("B", "Document", "F2"),
      finished("B"),
      request("C", "Document", "F3"),
      { method: "Page.frameDetached", params: { frameId: "F3" } },
      // Nobody waits for these.
      request("1.2", "EventSource"),
      request("D", "Script"),
      request("E", "Document", "F4", "http://other.test/"),
      // This one goes to another website.
      request("F", "Document", "F5"),
      request("F", "Document", "F5", "http://other.test/"),
      // Nobody says that this one is over, but its page is gone.
      request("1.3", "Fetch"),
      ...another,
      finished("G"),
      said("error", { type: "string", value: "Bad" }, error),
      said("assert", { type: "number", value: 5 }),
      said("warning", { type: "string", value: "Hm" }),
      {
        method: "Runtime.exceptionThrown",
        params: { exceptionDetails: { text: "Uncaught", exception: error } },
      },
      failed("error", "Failed to load resource: 404"),
      failed("warning", "It is slow"),
      { method: "Page.windowOpen", params: { url: `${SHOP}/new` } },
      { method: "Page.downloadWillBegin", params: { url: `${SHOP}/a.zip` } },
      said("error", { type: "string", value: "a".repeat(3000) }),
    ],
  });
  expect(await read()).toMatchObject({
    ready: true,
    log: [
      "Bad Error: x",
      "5",
      "Uncaught Error: x",
      `Failed to load resource: 404 ${SHOP}/api`,
      `New window: ${SHOP}/new`,
      `Download: ${SHOP}/a.zip`,
      "a".repeat(2000),
    ],
    more: false,
  });
}, 60_000);

test.concurrent("an answer says what is not there", async () => {
  const many = Array.from({ length: 60 }, (_, value) =>
    said("error", { type: "number", value }),
  );
  const text = `${"a".repeat(30_000)}the end`;
  const loads = inWorld({ onOpen: [...many, request("1.1", "Fetch")], text });
  const frame = inWorld({
    onOpen: [
      request("A", "Document"),
      finished("A"),
      request("B", "Document", "F2"),
    ],
    frames: Array.from({ length: 51 }, (_, index) => `${SHOP}/${index}`),
  });
  const slow = inWorld({ onOpen: another });
  const quiet = inWorld({ onOpen: many.slice(0, 50), text });
  const [first, inFrame, document, rest, late] = await Promise.all([
    // A request does not end, then one of a frame of the same website, and then the page itself.
    loads.read(),
    frame.read(),
    slow.read(),
    quiet.read({ from: 30_000, waitFor: "the end" }),
    quiet.read({ waitFor: "Welcome" }),
  ]);
  expect(first).toMatchObject({
    ready: false,
    text: "a".repeat(30_000),
    length: 30_007,
    truncated: true,
    log: { length: 50, 49: "49" },
    more: true,
  });
  expect(inFrame).toMatchObject({
    ready: false,
    frames: { length: 50, 49: `${SHOP}/49` },
    log: [],
    more: true,
  });
  expect(document).toMatchObject({ ready: false });
  expect(rest).toMatchObject({
    ready: true,
    text: "the end",
    truncated: false,
    log: { length: 50 },
    more: false,
  });
  expect(late).toMatchObject({ ready: false });
}, 60_000);

test.concurrent("each width gets its own picture, of the screen or of the whole page", async () => {
  const { read, paramsOf } = inWorld({});
  const answer = await read({ widths: [1280, 390], wholePage: true });
  const size = { height: 8000, pageWidth: 1280, pageHeight: 9000 };
  expect(answer).toMatchObject({
    screenshots: [
      { width: 1280, ...size },
      { width: 390, ...size },
    ],
  });
  const { screenshots } = Schema.decodeUnknownSync(
    Schema.Struct({
      screenshots: Schema.Array(Schema.Struct({ file: Schema.String })),
    }),
  )(answer);
  for (const { file } of screenshots) {
    expect(readFileSync(file, "utf8")).toBe("a picture");
  }
  expect(paramsOf("Page.navigate")).toHaveLength(2);
  expect(paramsOf("Emulation.setDeviceMetricsOverride")).toMatchObject([
    { width: 1280, height: 800, mobile: false },
    { width: 390, height: 844, mobile: true },
  ]);
  expect(await read({ widths: [390] })).toMatchObject({
    screenshots: [{ width: 390, height: 844 }],
  });
}, 60_000);

test.concurrent("an error has its reason, and nothing stays", async () => {
  const opened = (result: object) => ({ results: { "Page.navigate": result } });
  await Promise.all(
    (
      [
        [{ refusal: "Running as root is not supported" }, "Running as root"],
        [{ farewell: "No GPU" }, "The browser has ended. No GPU"],
        [{ type: "application/pdf" }, `${SHOP}/ is application/pdf`],
        [
          {
            ...opened({ errorText: "net::ERR_ABORTED" }),
            onOpen: [
              {
                method: "Network.responseReceived",
                params: {
                  type: "Document",
                  frameId: "F1",
                  response: { status: 204 },
                },
              },
            ],
          },
          "net::ERR_ABORTED. HTTP status: 204",
        ],
        [{ silent: "Page.enable" }, "No answer in 10 seconds: Page.enable"],
        [{ errors: { "Page.enable": "Not allowed" } }, "Not allowed"],
        [
          opened({ errorText: "net::ERR_CONNECTION_REFUSED" }),
          `${SHOP}/ did not open: net::ERR_CONNECTION_REFUSED`,
        ],
        [
          opened({ errorText: "net::ERR_ABORTED", isDownload: true }),
          "it is a download",
        ],
      ] as const
    ).map(async ([world, reason]) => {
      const { read, left } = inWorld(world);
      expect(await read()).toMatchObject(failure(reason));
      expect(left()).toEqual([]);
    }),
  );
  // The server gave a 500 with no text.
  const { read } = inWorld(
    opened({ errorText: "net::ERR_HTTP_RESPONSE_CODE_FAILURE" }),
  );
  expect(await read()).toMatchObject({ title: "Shop" });
  expect(await makeRead({ CHROME_PATH: "/no/chrome" }).read()).toMatchObject(
    failure("/no/chrome"),
  );
}, 60_000);

test.concurrent("only a web address without a password is opened", async () => {
  const { read, commands } = inWorld({});
  await Promise.all(
    [
      "file:///etc/passwd",
      "chrome://settings",
      "view-source:http://shop.test",
      "javascript:alert(1)",
      "http://ada:secret@shop.test",
      "http:\\\\shop.test",
    ].map(async (url) => {
      expect(await read({ url })).toMatchObject({
        _tag: "InvalidAbilityInput",
      });
    }),
  );
  expect(commands()).toEqual([]);
}, 60_000);

const PAGE = `<!doctype html><title>Home</title><p id=p>Loading</p><x-a></x-a>
  <iframe src="/frame"></iframe>
  <iframe src="http://localhost:PORT/never"></iframe>
  <iframe src="mailto:a@example.com"></iframe>
  <script>
    customElements.define("x-a", class extends HTMLElement {
      constructor() {
        super();
        this.attachShadow({ mode: "open" }).innerHTML =
          "<p>In a component</p><p style='display:none'>Nobody sees it</p>";
      }
    });
    fetch("/slow").then(() => { p.innerText = confirm("Sure?") ? "Yes" : "No"; });
  </script>`;
const hasBrowser = ["chromium", "google-chrome", "google-chrome-stable"].some(
  (name) => Bun.which(name) !== null,
);
/** It has the units 1 to 9, and the first part of a text ends in the second one. */
const FAMILY = "👨‍👩‍👧";
const LONG = `x${FAMILY}${"a".repeat(29_994)}${FAMILY}z`;
test.concurrent.skipIf(!hasBrowser)(
  "a real browser gives what a person sees, and starts no other program",
  async () => {
    const pages: Readonly<Record<string, string>> = {
      "/": PAGE,
      "/frame": "<p>In a frame</p>",
      "/mail": "<script>location = 'mailto:a@b.c'</script>",
      "/long": `<!doctype html><meta charset=utf-8>${LONG}`,
    };
    const server = Bun.serve({
      port: 0,
      idleTimeout: 0,
      fetch: async ({ url }) => {
        const { pathname, port } = new URL(url);
        if (pathname === "/never") {
          await Bun.sleep(60_000);
        }
        await Bun.sleep({ "/slow": 800, "/frame": 1500 }[pathname] ?? 0);
        const page = pages[pathname];
        return new Response(page?.replace("PORT", port) ?? "Nothing here", {
          status: page === undefined ? 404 : 200,
          headers: { "content-type": "text/html" },
        });
      },
    });
    const url = `http://127.0.0.1:${String(server.port)}`;
    const { read, left } = makeRead({});
    /** Stop at once if a page has started something. */
    const readSafely = async (input: Readonly<Record<string, unknown>>) => {
      const answer = await read(input);
      expect(existsSync(started)).toBe(false);
      return answer;
    };
    const ofHome = () => readdirSync(home).filter((name) => name[0] === ".");
    const before = ofHome();
    expect(
      await readSafely({ url, widths: [390], wholePage: true }),
    ).toMatchObject({
      title: "Home",
      status: 200,
      ready: true,
      text: expect.stringMatching(/^No\s+In a component\s+In a frame\s*$/u),
      // It still loads, and nobody waits for it.
      frames: expect.arrayContaining([
        `${url.replace("127.0.0.1", "localhost")}/never`,
      ]),
      log: expect.arrayContaining([
        expect.stringMatching(/404 .*\/slow$/u),
        "confirm, answered with no: Sure?",
      ]),
      screenshots: [{ width: 390 }],
    });
    expect(await readSafely({ url: `${url}/mail` })).toMatchObject({
      text: expect.stringContaining("blocked"),
    });
    expect(await readSafely({ url: `${url}/long`, from: 5 })).toMatchObject({
      text: FAMILY + "a".repeat(29_994),
      length: LONG.length,
      truncated: true,
    });
    // The browser has its own home, and so it leaves nothing in that of the user.
    expect(ofHome()).toEqual(before);
    expect(left()).toEqual([]);
    await server.stop(true);
  },
  60_000,
);
