import { Database } from "bun:sqlite";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";

const MAIN = fileURLToPath(
  new URL("../../packages/cli/src/main.ts", import.meta.url),
);

/** An answer that takes longer is a failure. History gives up after 3 seconds. */
const PATIENCE = 8_000;

export interface RunOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

const Message = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Number,
    result: Schema.Struct({
      isError: Schema.optionalKey(Schema.Boolean),
      structuredContent: Schema.optionalKey(Schema.Json),
      content: Schema.Struct({ text: Schema.String }).pipe(
        Schema.Array,
        Schema.optionalKey,
      ),
    }),
  }),
);
type Result = typeof Message.Type.result;

/** What an ability returned, or the error that it failed with. */
export const Outcome = Schema.Union([
  Schema.Struct({ ok: Schema.Json }),
  Schema.Struct({ error: Schema.Struct({ _tag: Schema.String }) }),
  /** The test stopped the process before it answered. */
  Schema.Literal("stopped"),
  /** The process stopped by itself, or does not answer. */
  Schema.Struct({ broken: Schema.String }),
]);
export type Outcome = typeof Outcome.Type;

const Failure = Schema.fromJsonString(Schema.Struct({ _tag: Schema.String }));
const failed = (text: string): Outcome => ({
  error: Schema.decodeSync(Failure)(text),
});

const start = (directory: string, log: string, options?: RunOptions) =>
  Bun.spawn(["bun", MAIN, "mcp"], {
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    env: { ...process.env, ...options?.env, SUCO_DATA: directory },
    stdin: "pipe",
    stdout: "pipe",
    stderr: Bun.file(log),
  });

/** A real `suco mcp` process. `id` differs for each one that starts. */
export class Server {
  readonly #process: ReturnType<typeof start>;
  readonly #replies = new Map<number, (result: Result) => void>();
  readonly #ended: Promise<void>;
  readonly #log: string;
  #stopping = false;
  #last = 0;

  constructor(
    readonly id: string,
    directory: string,
    options?: RunOptions,
  ) {
    this.#log = `${directory}/${id}.log`;
    this.#process = start(directory, this.#log, options);
    this.#ended = this.#read();
    void this.#request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "tear", version: "1" },
    });
    this.#write({ method: "notifications/initialized" });
  }

  async call(name: string, input: unknown): Promise<Outcome> {
    const result = await Promise.race([
      this.#request("tools/call", { name, arguments: input }),
      this.#ended,
      Bun.sleep(PATIENCE),
    ]);
    if (result === undefined) {
      return this.#stopping ? "stopped" : { broken: await this.#describe() };
    }
    return result.isError === true
      ? failed(result.content?.[0]?.text ?? "")
      : { ok: result.structuredContent ?? null };
  }

  async #describe() {
    const { exitCode } = this.#process;
    const state = exitCode === null ? "no answer" : `exit code ${exitCode}`;
    return `${this.id}: ${state}\n${await Bun.file(this.#log).text()}`;
  }

  /** Stop as an agent does, by closing stdin, or at once. */
  async stop(how: "close" | "kill"): Promise<Outcome> {
    this.#stopping = true;
    if (how === "close") {
      await this.#process.stdin.end();
      await Promise.race([this.#process.exited, Bun.sleep(PATIENCE)]);
      if (this.#process.exitCode === null) {
        this.#process.kill("SIGKILL");
        return { broken: `${this.id} does not stop` };
      }
      return { ok: null };
    }
    this.#process.kill("SIGKILL");
    await this.#process.exited;
    return { ok: null };
  }

  #request(method: string, params: unknown) {
    this.#last += 1;
    const id = this.#last;
    return new Promise<Result>((resolve) => {
      this.#replies.set(id, resolve);
      this.#write({ id, method, params });
    });
  }

  #write(message: object) {
    void this.#process.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`,
    );
    void this.#process.stdin.flush();
  }

  async #read() {
    let rest = "";
    for await (const text of this.#process.stdout.pipeThrough(
      new TextDecoderStream(),
    )) {
      const lines = (rest + text).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        const { id, result } = Schema.decodeSync(Message)(line);
        this.#replies.get(id)?.(result);
        this.#replies.delete(id);
      }
    }
  }
}

/** Run any suco CLI command, which exits when it ends. */
export const runCli = async (
  args: ReadonlyArray<string>,
  directory: string,
  options?: RunOptions,
): Promise<Outcome> => {
  const command = Bun.spawn(["bun", MAIN, ...args], {
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    env: {
      ...process.env,
      ...options?.env,
      SUCO_DATA: directory,
      LOG_LEVEL: "None",
    },
    stdout: "pipe",
    stderr: "pipe",
    timeout: PATIENCE,
    killSignal: "SIGKILL",
  });
  const [out, error, code] = await Promise.all([
    new Response(command.stdout).text(),
    new Response(command.stderr).text(),
    command.exited,
  ]);
  if (command.signalCode !== null) {
    return { broken: `${args.join(" ")} does not stop` };
  }
  return code === 0 ? { ok: JSON.parse(out) } : failed(error);
};

/** Run an ability with the CLI, which exits when the ability ends. */
export const runCommand = (
  name: string,
  input: unknown,
  directory: string,
  options?: RunOptions,
) =>
  runCli(["run", name, "--input", JSON.stringify(input)], directory, options);

/** Hold SQLite's write lock, as a slow process does. */
export const holdLock = async (
  directory: string,
  millis: number,
  file = "history.sqlite",
) => {
  using database = new Database(`${directory}/${file}`);
  database.exec("PRAGMA busy_timeout = 1000; BEGIN IMMEDIATE");
  await Bun.sleep(millis);
  database.exec("ROLLBACK");
};
