import {
  type Cause,
  Config,
  Effect,
  FileSystem,
  Path,
  Queue,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { type BrowserFailed, failed } from "./contract.ts";

const PROGRAMS = [
  "google-chrome-stable",
  "google-chrome",
  "chromium",
  "chromium-browser",
  "microsoft-edge",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
];
/**
 * A port would be open to each program on this computer, and a pipe is not. Two keep the browser from
 * the keychain of the user, and with the last one a script can ask for the name of an element.
 */
const FLAGS =
  "--headless=new --remote-debugging-pipe --no-first-run --disable-extensions --disable-background-networking --disable-component-update --disable-features=Prerender2 --hide-scrollbars --mute-audio --password-store=basic --use-mock-keychain --enable-blink-features=ComputedAccessibilityInfo";
/** All that the browser gets of the variables of Suco. The others can have a key or the desktop in them. */
const VARIABLES =
  "PATH LANG LC_ALL TZ TMPDIR http_proxy https_proxy all_proxy no_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY SystemRoot LOCALAPPDATA";
const readVariable = (name: string) =>
  Config.String(name).pipe(Config.withDefault(undefined));
/** Without this, a page can start another program of the user, such as the one for mail, also without a click. */
const PREFERENCES = `{"policy":{"url_blocklist":["*"],"url_allowlist":["http://*","https://*","about:*","blob:*","data:*","javascript:*"]}}`;

const { Array, Int, optionalKey, String, Struct, Unknown } = Schema;
const text = optionalKey(String);
const Value = Struct({ value: optionalKey(Unknown), description: text });
export const Thrown = Struct({ text: String, exception: optionalKey(Value) });
const Params = Struct({
  type: text,
  url: text,
  requestId: text,
  frameId: text,
  request: optionalKey(Struct({ url: String })),
  response: optionalKey(Struct({ status: Int })),
  args: optionalKey(Array(Value)),
  exceptionDetails: optionalKey(Thrown),
  entry: optionalKey(Struct({ level: String, text: String, url: text })),
});
export type Params = typeof Params.Type;
/** An answer has the `id` of its command, and an event has a `method`. */
const Message = Struct({
  id: optionalKey(Int),
  result: optionalKey(Unknown),
  error: optionalKey(Struct({ message: String })),
  method: text,
  params: optionalKey(Params),
});
type Message = typeof Message.Type;
const decode = Schema.decodeEffect(Schema.fromJsonString(Message));
const Command = Schema.fromJsonString(Schema.Record(String, Unknown));
const Target = Struct({ targetId: String });
const Session = Struct({ sessionId: String });

export const within = (seconds: number, what: string) =>
  Effect.timeoutOrElse({
    duration: `${seconds} seconds`,
    orElse: () => failed(`No answer in ${seconds} seconds: ${what}`),
  });

/**
 * Make a function that starts a browser with a new, empty profile and one empty page, until the scope
 * ends. It speaks https://chromedevtools.github.io/devtools-protocol/tot/.
 */
export const makeStart = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const setting = yield* readVariable("CHROME_PATH");
  const names = VARIABLES.split(" ").map((name) => [name, readVariable(name)]);
  const given = yield* Config.all(Object.fromEntries(names));

  return Effect.fnUntraced(
    function* (onEvent: (method: string, params: Params) => void) {
      const program = setting || PROGRAMS.find((name) => Bun.which(name));
      if (program === undefined) {
        return yield* failed(
          "There is no Chrome, Chromium or Edge. Install one, or set CHROME_PATH to its program",
        );
      }
      const profile = yield* fs.makeTempDirectoryScoped({ prefix: "suco-" });
      const folder = paths.join(profile, "Default");
      yield* fs.makeDirectory(folder);
      yield* fs.writeFileString(paths.join(folder, "Preferences"), PREFERENCES);

      const commands = yield* Queue.unbounded<string, Cause.Done>();
      const stream = Stream.encodeText(Stream.fromQueue(commands));
      const args = [...FLAGS.split(" "), `--user-data-dir=${profile}`];
      const browser = yield* spawner.spawn(
        ChildProcess.make(program, [...args, "about:blank"], {
          env: {
            ...given,
            // It writes certificates and a cache there, and could ask the desktop for programs over D-Bus.
            HOME: profile,
            DBUS_SESSION_BUS_ADDRESS: "disabled:",
            // It leaves downloads there, but its socket cannot have a longer path.
            ...(profile.length < 60 && { TMPDIR: profile }),
          },
          killSignal: "SIGKILL",
          stdin: "ignore",
          stdout: "ignore",
          additionalFds: {
            fd3: { type: "input", stream },
            fd4: { type: "output" },
          },
        }),
      );
      // It ends with the pipe and cleans up then, also if somebody kills Suco.
      yield* Effect.addFinalizer(() =>
        Queue.end(commands).pipe(
          Effect.andThen(browser.exitCode),
          Effect.timeout("2 seconds"),
          Effect.ignore,
        ),
      );

      let said = "";
      yield* browser.stderr.pipe(
        Stream.decodeText,
        Stream.runForEach((part) =>
          Effect.sync(() => {
            said = (said + part).slice(-2000);
          }),
        ),
        Effect.forkScoped,
      );
      const replies = yield* Queue.unbounded<Message, BrowserFailed>();
      yield* browser.getOutputFd(4).pipe(
        Stream.decodeText,
        // This ends each message, and no message has a line break.
        Stream.map((part) => part.replaceAll("\0", "\n")),
        Stream.splitLines,
        Stream.mapEffect((line) => decode(line)),
        Stream.runForEach((message) => {
          if (message.method === undefined) {
            return Queue.offer(replies, message);
          }
          onEvent(message.method, message.params ?? {});
          return Effect.void;
        }),
        Effect.match({
          onSuccess: () => "",
          onFailure: ({ message }) => message,
        }),
        // It can say why a moment later, or never, if it lives on without the pipe.
        Effect.tap(Effect.sleep("500 millis")),
        Effect.flatMap((why) =>
          Queue.fail(replies, failed(`The browser has ended. ${why}${said}`)),
        ),
        Effect.forkScoped,
      );

      const now: { id: number; sessionId?: string } = { id: 0 };
      /** Give a command, and wait for its result. */
      const ask = Effect.fnUntraced(
        function* <A>(
          method: string,
          params: object,
          result: Schema.Codec<A, unknown>,
          seconds = 10,
        ) {
          const id = (now.id += 1);
          const line = yield* Schema.encodeEffect(Command)({
            ...now,
            method,
            params,
          });
          yield* Queue.offer(commands, `${line}\0`);
          const reply = yield* Queue.take(replies).pipe(
            Effect.repeat({ until: (one) => one.id === id }),
            within(seconds, `${method}. A page can be busy`),
          );
          return reply.error
            ? yield* failed(reply.error.message)
            : yield* Schema.decodeUnknownEffect(result)(reply.result);
        },
        Effect.catchTag("SchemaError", ({ message }) => failed(message)),
      );
      const page = { url: "about:blank" };
      // On a busy computer, the browser can need long until it is there.
      const { targetId } = yield* ask("Target.createTarget", page, Target, 30);
      const attach = { targetId, flatten: true };
      const session = yield* ask("Target.attachToTarget", attach, Session);
      // From here on, all commands are for this page.
      now.sessionId = session.sessionId;
      return { ask, frameId: targetId };
    },
    Effect.catchTag("PlatformError", ({ message }) => failed(message)),
  );
});
