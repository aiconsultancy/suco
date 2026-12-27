/**
 * A small imitation of a browser, which `tests/browser.test.ts` starts as a program. It speaks the
 * DevTools protocol over the pipe, with the messages of
 * https://chromedevtools.github.io/devtools-protocol/tot/, and knows no web pages: the file in its
 * first argument says what happens.
 */
import {
  appendFileSync,
  closeSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from "node:fs";

export interface World {
  /** What it says on stderr before it ends at once. */
  readonly refusal?: string;
  /** What it says before it closes the pipe, and lives on. */
  readonly farewell?: string;
  /** A command without an answer. The one that clicks or fills in is `act`. */
  readonly silent?: string;
  /** Other answers than the usual ones. */
  readonly results?: Readonly<Record<string, unknown>>;
  readonly errors?: Readonly<Record<string, string>>;
  /** What happens when a page opens. */
  readonly onOpen?: ReadonlyArray<{
    readonly method: string;
    readonly params: unknown;
  }>;
  readonly text?: string;
  /** Why nothing was clicked or filled in. */
  readonly act?: string;
  readonly type?: string;
  readonly frames?: ReadonlyArray<string>;
  /** What it answers for a card, and a file that somebody else makes in the meantime. */
  readonly card?: unknown;
  readonly rival?: string;
}
interface Command {
  readonly id: number;
  readonly method: string;
  /** The two names are only in `Runtime.callFunctionOn`. */
  readonly params: {
    readonly functionDeclaration?: string;
    readonly arguments?: ReadonlyArray<{ readonly value: unknown }>;
  };
  readonly sessionId?: string;
}

const [, , file = "", ...args] = process.argv;
const world: World = JSON.parse(readFileSync(file, "utf8"));
const keep = (what: unknown) => {
  appendFileSync(`${file}.log`, `${JSON.stringify(what)}\n`);
};
const profile = args.find((one) => one.startsWith("--user-data-dir="));
keep({
  args,
  preferences: readFileSync(
    `${profile?.slice(16) ?? ""}/Default/Preferences`,
    "utf8",
  ),
  env: process.env,
});
if (world.refusal !== undefined) {
  writeSync(2, world.refusal);
  process.exit(1);
}

if (world.farewell !== undefined) {
  writeSync(2, world.farewell);
  closeSync(4);
  await Bun.sleep(60_000);
}

const isAct = ({ functionDeclaration = "" }: Command["params"]) =>
  functionDeclaration.includes("dispatchEvent");
const valueOf = (params: Command["params"]) => {
  const { text = "Hello", type = "text/html", frames = [], act = "" } = world;
  const { functionDeclaration, arguments: values } = params;
  if (functionDeclaration === undefined || values === undefined) {
    throw new Error("A real browser refuses this call");
  }
  const [first] = values;
  if (world.card !== undefined) {
    if (world.rival !== undefined) {
      writeFileSync(world.rival, "of somebody else");
    }
    return world.card;
  }
  if (isAct(params)) {
    return act;
  }
  if (functionDeclaration.includes(":focus")) {
    return true;
  }
  if (functionDeclaration.includes("scrollTo")) {
    // It grows after somebody went down.
    return { pageWidth: 1280, pageHeight: first?.value === 0 ? 9000 : 1000 };
  }
  return first === undefined
    ? {
        url: "http://shop.test/",
        title: "Shop",
        status: 200,
        text,
        length: text.length,
        frames,
        type,
      }
    : text.includes(String(first.value));
};
const resultOf = (method: string, params: Command["params"]): unknown => {
  switch (method) {
    case "Target.createTarget":
      return { targetId: "F1" };
    case "Target.attachToTarget":
      return { sessionId: "S1" };
    case "Page.createIsolatedWorld":
      return { executionContextId: 7 };
    case "Page.captureScreenshot":
      return { data: Buffer.from("a picture").toString("base64") };
    case "Runtime.callFunctionOn":
      return { result: { type: "object", value: valueOf(params) } };
    default:
      return {};
  }
};

const tell = (message: unknown) => writeSync(4, `${JSON.stringify(message)}\0`);
let rest = "";
for await (const chunk of Bun.file(3)
  .stream()
  .pipeThrough(new TextDecoderStream())) {
  const all = (rest + chunk).split("\0");
  rest = all.pop() ?? "";
  for (const line of all) {
    const command: Command = JSON.parse(line);
    const { id, method, params, sessionId } = command;
    keep({ method, params, sessionId });
    for (const event of method === "Page.navigate"
      ? (world.onOpen ?? [])
      : []) {
      tell({ sessionId, ...event });
    }
    const message = world.errors?.[method];
    const result = world.results?.[method] ?? resultOf(method, params);
    if (world.silent !== (isAct(params) ? "act" : method)) {
      tell({
        id,
        sessionId,
        ...(message ? { error: { message } } : { result }),
      });
    }
  }
}
