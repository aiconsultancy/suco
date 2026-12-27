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
import { Schema } from "effect";

const { Array, Int, optionalKey, Record, String, Struct, Unknown } = Schema;
export const World = Struct({
  /** What it says on stderr before it ends at once. */
  refusal: optionalKey(String),
  /** What it says before it closes the pipe, and lives on. */
  farewell: optionalKey(String),
  /** A command without an answer. The one that clicks or fills in is `act`. */
  silent: optionalKey(String),
  /** Other answers than the usual ones. */
  results: optionalKey(Record(String, Unknown)),
  errors: optionalKey(Record(String, String)),
  /** What happens when a page opens. */
  onOpen: optionalKey(Array(Struct({ method: String, params: Unknown }))),
  text: optionalKey(String),
  /** Why nothing was clicked or filled in. */
  act: optionalKey(String),
  type: optionalKey(String),
  frames: optionalKey(Array(String)),
  /** What it answers for a card, and a file that somebody else makes in the meantime. */
  card: optionalKey(Unknown),
  rival: optionalKey(String),
});
const Command = Struct({
  id: Int,
  method: String,
  params: Record(String, Unknown),
  sessionId: optionalKey(String),
});

const [, , file = "", ...args] = process.argv;
const world = Schema.decodeSync(Schema.fromJsonString(World))(
  readFileSync(file, "utf8"),
);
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

const Call = Struct({
  functionDeclaration: String,
  arguments: Array(Struct({ value: Unknown })),
});
const isAct = (params: unknown) =>
  JSON.stringify(params).includes("dispatchEvent");
const valueOf = (params: unknown) => {
  const { text = "Hello", type = "text/html", frames = [], act = "" } = world;
  const call = Schema.decodeUnknownSync(Call)(params);
  const [first] = call.arguments.map(({ value }) => value);
  if (world.card !== undefined) {
    if (world.rival !== undefined) {
      writeFileSync(world.rival, "of somebody else");
    }
    return world.card;
  }
  if (isAct(params)) {
    return act;
  }
  if (call.functionDeclaration.includes(":focus")) {
    return true;
  }
  if (call.functionDeclaration.includes("scrollTo")) {
    // It grows after somebody went down.
    return { pageWidth: 1280, pageHeight: first === 0 ? 9000 : 1000 };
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
    : text.includes(globalThis.String(first));
};
const resultOf = (method: string, params: unknown): unknown => {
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
    const command = Schema.decodeSync(Schema.fromJsonString(Command))(line);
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
