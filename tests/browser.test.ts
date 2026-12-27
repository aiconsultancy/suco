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
const PASSWORD = 's3cret&pw "x"';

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

/** A small computer cannot start many browsers at the same time. */
const running = new Set<Promise<unknown>>();
const inTurn = async <A>(work: () => Promise<A>) => {
  while (running.size >= 8) {
    await Promise.race(running);
  }
  const turn = work();
  const ended = turn.catch(() => undefined);
  running.add(ended);
  return turn.finally(() => running.delete(ended));
};

type Env = Readonly<Record<string, string>>;
/** Run the abilities with a temporary folder of their own. */
const makeRun = (env: Env) => {
  const temporary = mkdtempSync(join(home, "t"));
  const start = async (name: string, input: unknown) => {
    const child = Bun.spawn(
      [process.execPath, MAIN, "run", name, "--input", JSON.stringify(input)],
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
    // Stop at once if a page has started something.
    expect(existsSync(started)).toBe(false);
    const output: unknown = JSON.parse(exitCode === 0 ? stdout : stderr);
    return output;
  };
  const run = (name: string, input: unknown) =>
    "CHROME_PATH" in env
      ? start(name, input)
      : inTurn(() => start(name, input));
  /** What stays there, without the pictures. */
  const left = () =>
    readdirSync(temporary).filter((name) => !name.startsWith("suco-page-"));
  return {
    read: (input: object = {}) =>
      run("read-browser-page", { url: `${SHOP}/`, ...input }),
    go: (steps: ReadonlyArray<object>, input: object = {}) =>
      run("run-browser-steps", { steps, ...input }),
    left,
  };
};
const failure = (reason: string) => ({
  error: { _tag: "BrowserFailed", reason: expect.stringContaining(reason) },
});

const Line = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown),
);
/** The imitation, in which this happens. */
const inWorld = (world: typeof World.Type, env: Env = {}) => {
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
    ...makeRun({ CHROME_PATH: program, ...env }),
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
  expect(await makeRun({ CHROME_PATH: "/no/chrome" }).read()).toMatchObject(
    failure("/no/chrome"),
  );
}, 60_000);

test.concurrent("only a web address without a password is opened", async () => {
  const { read, go, commands } = inWorld({});
  const invalid = { _tag: "InvalidAbilityInput" };
  await Promise.all(
    [
      "file:///etc/passwd",
      "chrome://settings",
      "view-source:http://shop.test",
      "javascript:alert(1)",
      "http://ada:secret@shop.test",
      "http:\\\\shop.test",
    ].map(async (url) => {
      expect(await read({ url })).toMatchObject(invalid);
      expect(await go([{ open: url }])).toMatchObject(invalid);
    }),
  );
  expect(commands()).toEqual([]);
}, 60_000);

const click = { click: "Pay" };
test.concurrent("steps say where they stopped, and if that did something", async () => {
  const pay = [{ open: SHOP }, click, { wait: "Hello" }];
  const fine = inWorld({});
  const covered = inWorld({ act: "This is over it: <div>" });
  const silent = inWorld({ silent: "act" });
  const late = inWorld({ text: "Wait" });
  const refused = inWorld({
    results: { "Page.navigate": { errorText: "net::ERR_CONNECTION_REFUSED" } },
  });
  const stopped = (step: number, reason: string, uncertain: boolean) => ({
    done: step - 1,
    stopped: { step, reason: expect.stringContaining(reason), uncertain },
  });
  const answers = await Promise.all(
    [fine, covered, silent, late, refused].map(({ go }) => go(pay)),
  );
  expect(answers).toMatchObject([
    { done: 3, stopped: null, text: "Hello", ready: true, log: [] },
    stopped(2, "This is over it: <div>", false),
    stopped(2, "No answer in 10 seconds: Runtime.callFunctionOn", true),
    stopped(3, '"Hello" did not come in 15 seconds', false),
    stopped(1, `${SHOP} did not open: net::ERR_CONNECTION_REFUSED`, false),
  ]);
  // If nobody knows what it did, it is not sent again.
  const acts = ({ paramsOf }: typeof fine) =>
    paramsOf("Runtime.callFunctionOn").filter((params) =>
      JSON.stringify(params).includes("dispatchEvent"),
    );
  expect(acts(fine)).toMatchObject([
    { arguments: [{ value: "Pay" }], userGesture: true },
  ]);
  expect(acts(covered).length).toBeGreaterThan(20);
  expect(acts(silent)).toHaveLength(1);
}, 60_000);

test.concurrent("after a step, no error says that nothing happened", async () => {
  const { go, left } = inWorld({
    results: { "Page.captureScreenshot": { data: 1 } },
  });
  expect(await go([{ open: SHOP }, click], { screenshot: true })).toMatchObject(
    { error: { _tag: "StepsUncertain", done: 2 } },
  );
  expect(left()).toEqual([]);
}, 60_000);

const secret = { secret: "BROWSER_PASSWORD" };
const OWN = { BROWSER_PASSWORD: PASSWORD, BROWSER_PASSWORD_SITE: `${SHOP}/x` };
test.concurrent("a password goes only into the field, and into no answer", async () => {
  const forms = [
    PASSWORD,
    encodeURIComponent(PASSWORD),
    "s3cret%26pw+%22x%22",
    JSON.stringify(PASSWORD),
    // A cut leaves a part of it.
    `${"a".repeat(1995)}${PASSWORD}`,
  ];
  const world = {
    onOpen: forms.map((value) => said("error", { type: "string", value })),
    text: `${"a".repeat(29_995)}${PASSWORD}`,
  };
  const { go, commands, paramsOf } = inWorld(world, OWN);
  const fill = { fill: "Password", with: secret, enter: true };
  const answer = JSON.stringify(
    await go([{ open: SHOP }, fill], { screenshot: true }),
  );
  expect(answer).toContain('"done":2');
  expect(answer).toContain("<redacted>");
  expect(answer).not.toContain("s3");
  // The page shows it, so there is no picture.
  expect(answer).not.toContain("screenshot");
  const [filled] = commands().filter((one) =>
    JSON.stringify(one).includes("s3cret"),
  );
  expect(filled).toMatchObject({
    params: {
      arguments: ["Password", PASSWORD, SHOP].map((value) => ({ value })),
    },
  });
  expect(paramsOf("Input.dispatchKeyEvent")).toMatchObject([
    { type: "keyDown", key: "Enter" },
    { type: "keyUp", key: "Enter" },
  ]);
  const plain = inWorld({}, OWN);
  expect(
    await plain.go([{ open: SHOP }, fill], { screenshot: true }),
  ).toMatchObject({ screenshot: { width: 1280, height: 800 } });
}, 60_000);

test.concurrent("without a website for the password, no browser starts", async () => {
  const all = [{ open: SHOP }, { fill: "Password", with: secret }];
  const { BROWSER_PASSWORD, BROWSER_PASSWORD_SITE } = OWN;
  const site = failure("Set BROWSER_PASSWORD_SITE");
  await Promise.all(
    (
      [
        [{ BROWSER_PASSWORD }, site],
        [{ BROWSER_PASSWORD, BROWSER_PASSWORD_SITE: "shop.test" }, site],
        [{ BROWSER_PASSWORD, BROWSER_PASSWORD_SITE: "about:blank" }, site],
        [{ BROWSER_PASSWORD: "short", BROWSER_PASSWORD_SITE }, site],
        [{ BROWSER_PASSWORD_SITE }, { error: { _tag: "SecretMissing" } }],
      ] as const
    ).map(async ([env, error]) => {
      const { go, commands } = inWorld({}, env);
      expect(await go(all)).toMatchObject(error);
      expect(commands()).toEqual([]);
    }),
  );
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
const LOGIN = `<!doctype html><form method=post action="/in">
  <label for=e>Email</label><input id=e name=email>
  <label>Password <input type=password name=password></label>
  <label>Country <select name=country><option value=nl>Netherlands<option value=de>Germany</select></label>
  <label><input type=checkbox name=ok> I agree</label>
  <button>Sign in</button></form>
  <script>addEventListener("beforeunload", (event) => event.preventDefault())</script>`;
const STORE = `<!doctype html>
  <button onclick="p.innerText += o.isConnected ? ' too early' : ' paid'">Pay</button>
  <div id=o style="position:fixed;inset:0">Wait</div>
  <button>Save</button><a href="/">Save</a><button disabled>Off</button>
  <ul role=menu><li role=menuitem><a target=_blank href="/frame">New</a></li></ul>
  <input placeholder=Find onkeydown="if (event.key === 'Enter') p.innerText += ' ' + value"><p id=p>Shop</p>
  <script>const o = document.getElementById("o"); setTimeout(() => o.remove(), 1500)</script>`;
const NOTE = `<!doctype html><form method=post action="/wrong">
  <label>Note <input name=note></label><button name=do value=preview formaction="/in">Preview</button></form>`;
/** The page moves the focus to a button when a field changes, at once or a moment later. */
const EDITION = `<!doctype html><p id=p>Editions</p><button id=d onclick="p.innerText = 'Deleted'">Delete</button>
  <label>Now <input onchange="d.focus()"></label>
  <label>Always <input id=a onblur="d.focus()" onfocus="d.focus()"></label>
  <label>Edition <select><option>New<option disabled value=old>Legacy<option value=1>Same<option value=2>Same<option value=1>Last<option value=3>Twice<option value=3>Twice</select></label>
  <label>Away <input onchange="location = '/frame'"></label>
  <label>Size <select onfocus="this.innerHTML = '<option>None<option>Large'"><option>None<option>Large</select></label>
  <div id=w><label>Name <input onfocus="w.innerHTML = '<label>Name <input></label>'"></label></div>
  <output id=q></output><script>onchange = ({ target }) => { q.value += ' Chosen: ' + (target.selectedOptions?.[0].label ?? target.value); }</script>`;
/** Things that change while somebody goes to them. */
const LIVE = `<!doctype html><p id=p>Live</p><div id=u><button onclick="p.innerText += ' old'">Up</button></div>
  <button onpointerdown="this.remove()" onclick="p.innerText += ' gone'">Shy</button>
  <button onpointerdown="this.disabled = true" onclick="p.innerText += ' off'">Once</button>
  <button onpointerdown="m.hidden = false; document.body.style.pointerEvents = 'none'" onclick="p.innerText += ' twice'">Menu</button>
  <div id=m hidden style="pointer-events:auto"><button onclick="p.innerText += ' item'">Item</button></div>
  <label>Turned <input type=password onfocus="type = 'text'"></label>
  <div style="height:3000px"></div><div id=f><button onclick="p.innerText += ' old'">Far</button></div>
  <script>
    onscroll = () => { f.innerHTML = '<button>Far</button>'; f.firstChild.onclick = () => { p.innerText += ' new'; }; };
  </script>`;
const framed = (cover: string) =>
  `<!doctype html><iframe src="/inner" style="margin:200px;border:20px solid;height:60px"></iframe>${cover}`;
/** It has the units 1 to 9, and the first part of a text ends in the second one. */
const FAMILY = "👨‍👩‍👧";
const LONG = `x${FAMILY}${"a".repeat(29_994)}${FAMILY}z`;
const PAGES: Readonly<Record<string, string>> = {
  "/": PAGE,
  "/frame": "<p>In a frame</p>",
  "/mail": "<script>location = 'mailto:a@b.c'</script>",
  "/long": `<!doctype html><meta charset=utf-8>${LONG}`,
  "/login": LOGIN,
  "/store": STORE,
  "/note": NOTE,
  "/edition": EDITION,
  "/live": LIVE,
  "/inner": `<button onclick="innerText = 'Clicked'">Inside</button>`,
  "/framed": framed("<p style='position:absolute;top:0'>Not over it</p>"),
  "/covered": framed("<div style='position:fixed;inset:0'>Cover</div>"),
};
const serve = () =>
  Bun.serve({
    port: 0,
    idleTimeout: 0,
    fetch: async (request) => {
      const { pathname, port } = new URL(request.url);
      const headers = { "content-type": "text/html" };
      if (pathname === "/in") {
        const values = [...(await request.formData()).values()];
        return new Response(`Welcome ${values.join(", ")}`, { headers });
      }
      if (pathname === "/never") {
        await Bun.sleep(60_000);
      }
      await Bun.sleep({ "/slow": 800, "/frame": 1500 }[pathname] ?? 0);
      const page = PAGES[pathname];
      return new Response(page?.replace("PORT", port) ?? "Nothing here", {
        status: page === undefined ? 404 : 200,
        headers,
      });
    },
  });
const hasBrowser = ["chromium", "google-chrome", "google-chrome-stable"].some(
  (name) => Bun.which(name) !== null,
);
test.concurrent.skipIf(!hasBrowser)(
  "a real browser gives what a person sees, and starts no other program",
  async () => {
    const server = serve();
    const url = `http://127.0.0.1:${String(server.port)}`;
    const { read, left } = makeRun({});
    const ofHome = () => readdirSync(home).filter((name) => name[0] === ".");
    const before = ofHome();
    expect(await read({ url, widths: [390], wholePage: true })).toMatchObject({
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
    expect(await read({ url: `${url}/mail` })).toMatchObject({
      text: expect.stringContaining("blocked"),
    });
    expect(await read({ url: `${url}/long`, from: 5 })).toMatchObject({
      text: FAMILY + "a".repeat(29_994),
      length: LONG.length,
      truncated: true,
    });
    // The browser has its own home, and so it leaves nothing in that of the user.
    expect(ofHome()).toEqual(before);
    expect(left()).toEqual([]);
    await server.stop(true);
  },
  120_000,
);

test.concurrent.skipIf(!hasBrowser)(
  "a real browser goes through a form, and stops if it is not clear",
  async () => {
    const server = serve();
    const url = `http://127.0.0.1:${String(server.port)}`;
    const { go, left } = makeRun({
      BROWSER_PASSWORD: PASSWORD,
      BROWSER_PASSWORD_SITE: url,
    });
    const login = { open: `${url}/login` };
    const store = { open: `${url}/store` };
    const edition = { open: `${url}/edition` };
    const live = { open: `${url}/live` };
    const fill = { fill: "Password", with: secret };
    const agree = { click: "I agree" };
    const all = go([
      store,
      // Something is over it at first.
      { click: "Pay" },
      { fill: "Find", with: "tea", enter: true },
      { click: "New" },
      { wait: "Shop paid tea" },
      login,
      agree,
      // The page asks if it may lose this, but nobody is there.
      login,
      { fill: "Email", with: "ada@example.com" },
      fill,
      { fill: "Country", with: "Germany" },
      agree,
      { click: "Sign in" },
      { wait: "Welcome" },
    ]);
    const other = { open: login.open.replace("127.0.0.1", "localhost") };
    const stops = Promise.all(
      [
        [other, fill],
        [login, { click: "Sign" }],
        [store, { click: "Save" }],
        [{ open: `${url}/covered` }, { click: "Inside" }],
        [edition, { fill: "Edition", with: "Legacy" }],
        [edition, { fill: "Edition", with: "old" }],
        [edition, { fill: "Edition", with: "Same" }],
        [edition, { fill: "Edition", with: "1" }],
        [live, { fill: "Turned", with: secret }],
      ].map((steps) => go(steps)),
    );
    const kept = go([edition, { fill: "Now", with: "x", enter: true }]);
    const lost = go([edition, { fill: "Always", with: "x", enter: true }]);
    // One before it has the same value.
    const last = go([
      edition,
      { fill: "Edition", with: "2" },
      { fill: "Edition", with: "Twice" },
      { fill: "Edition", with: "Last" },
    ]);
    const anew = go([
      edition,
      { fill: "Size", with: "Large" },
      { fill: "Name", with: "Ada" },
    ]);
    const far = go([live, { click: "Far" }]);
    const shy = go([
      live,
      ...["Shy", "Once", "Menu", "Item"].map((name) => ({ click: name })),
    ]);
    const away = go([edition, { fill: "Away", with: "x", enter: true }]);
    const framedAndSent = go([
      { open: `${url}/framed` },
      { click: "Inside" },
      { wait: "Clicked" },
      { open: `${url}/note` },
      // The key takes the button of the form, with its own address and value.
      { fill: "Note", with: "tea", enter: true },
      { wait: "Welcome tea, preview" },
    ]);
    expect(await all).toMatchObject({
      stopped: null,
      ready: true,
      text: "Welcome ada@example.com, <redacted>, de, on",
      log: expect.arrayContaining([`New window: ${url}/frame`]),
    });
    expect(await framedAndSent).toMatchObject({ stopped: null, done: 6 });
    expect(await anew).toMatchObject({
      stopped: null,
      text: expect.stringContaining("Chosen: Large Chosen: Ada"),
    });
    expect(await far).toMatchObject({
      stopped: null,
      text: expect.stringMatching(/^Live new\s/u),
    });
    // As for a person, the click ends when the button is gone, off or covered.
    expect(await shy).toMatchObject({
      stopped: null,
      text: expect.stringMatching(/^Live item\s/u),
      log: expect.arrayContaining(
        ["The page took it away", "It is disabled", "This is over it: <"].map(
          (why): unknown =>
            expect.stringContaining(`The click ended early. ${why}`),
        ),
      ),
    });
    expect(await away).toMatchObject({ stopped: { step: 2 } });
    expect(await last).toMatchObject({
      stopped: null,
      text: expect.stringContaining("Chosen: Last"),
    });
    // The key never goes to the button that has the focus then.
    expect(await kept).toMatchObject({
      stopped: null,
      text: expect.stringContaining("Editions"),
    });
    expect(await lost).toMatchObject({
      stopped: { reason: expect.stringContaining("focus"), uncertain: true },
      text: expect.stringContaining("Editions"),
    });
    expect(await stops).toMatchObject(
      [
        `with the type password at ${url}`,
        "I agree | Sign in",
        "More than one",
        "This is over it: <div",
        "It does not take this value. New | Same | Same | Last | Twice | Twice",
        "It does not take this value. New | Same | Same | Last | Twice | Twice",
        "More than one option has this name",
        "More than one option has this name",
        `with the type password at ${url}`,
      ].map((reason) => ({
        done: 1,
        stopped: {
          step: 2,
          reason: expect.stringContaining(reason),
          uncertain: false,
        },
      })),
    );
    expect(left()).toEqual([]);
    await server.stop(true);
  },
  120_000,
);
