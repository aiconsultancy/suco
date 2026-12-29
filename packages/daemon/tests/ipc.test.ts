import { afterEach, describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import * as Net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit, Schema, Scope } from "effect";
import {
  MAX_UNIX_SOCKET_PATH_BYTES,
  sendIpcRequest,
  startIpcServer,
  type IpcHandler,
  type IpcRequest,
} from "../src/internal/ipc.ts";

const decodeUnknownJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);
const encodeJsonString = Schema.encodeSync(
  Schema.fromJsonString(Schema.String),
);

const tempDirs: Array<string> = [];

const makeTempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "suco-ipc-"));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

const sendRawLine = (socketPath: string, payload: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const client = Net.createConnection({ path: socketPath });
    let data = "";
    client.setEncoding("utf8");
    client.once("error", reject);
    client.on("data", (chunk) => {
      data += chunk;
      const newline = data.indexOf("\n");
      if (newline !== -1) {
        client.end();
        resolve(data.slice(0, newline));
      }
    });
    client.once("end", () => {
      resolve(data.trim());
    });
    client.once("connect", () => {
      client.write(payload);
    });
  });

const spawnStaleSocket = async (socketPath: string): Promise<void> => {
  const proc = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const net = require("node:net"); const s = net.createServer(); s.listen(${encodeJsonString(socketPath)}, () => process.stdout.write("ready\\n")); setInterval(() => {}, 10000);`,
    ],
    { stdout: "pipe" },
  );
  const reader = proc.stdout.getReader();
  await reader.read();
  proc.kill("SIGKILL");
  await proc.exited;
};

const defaultHandler: IpcHandler = (request) => {
  switch (request.type) {
    case "status":
      return Effect.succeed({
        type: "status",
        pid: 12345,
        startedAt: "2026-12-29T12:00:00.000Z",
        services: [
          { name: "cron", type: "cron", state: "ready", reason: null },
        ],
        activeRuns: [],
      });
    case "runs":
      return Effect.succeed({
        type: "runs",
        runs: [
          {
            runId: "01940000-0000-7000-8000-000000000001",
            startedAt: "2026-12-29T12:00:01.000Z",
            service: "cron",
            trigger: "heartbeat",
            target: "noop",
          },
        ],
      });
    case "cancel":
      return Effect.succeed({
        type: "cancel",
        runId: request.runId,
        status: request.runId === "missing" ? "not_found" : "cancelled",
        reason: request.runId === "missing" ? "Unknown run ID." : null,
      });
    case "reload":
      return Effect.succeed({
        type: "reload",
        reloaded: true,
        generation: 2,
      });
    case "stop":
      return Effect.succeed({
        type: "stop",
        stopped: true,
        timedOut: false,
        reason: null,
      });
  }
};

const runScoped = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.runPromise);

describe("daemon IPC", () => {
  test("creates missing private directory (0700) and socket (0600), handles all 5 requests, and cleans up on close", () => {
    const base = makeTempDir();
    const stateDir = join(base, "state");
    const socketPath = join(stateDir, "daemon.sock");

    return runScoped(
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        yield* startIpcServer({ socketPath, handler: defaultHandler }).pipe(
          Scope.provide(scope),
        );

        expect(existsSync(socketPath)).toBe(true);
        expect(statSync(stateDir).mode & 0o777).toBe(0o700);
        expect(statSync(socketPath).mode & 0o777).toBe(0o600);

        const requests: ReadonlyArray<IpcRequest> = [
          { type: "status" },
          { type: "runs" },
          { type: "cancel", runId: "01940000-0000-7000-8000-000000000001" },
          { type: "cancel", runId: "missing" },
          { type: "reload" },
          { type: "stop" },
        ];

        const responses = yield* Effect.forEach(requests, (req) =>
          sendIpcRequest(req, { socketPath }),
        );

        expect(responses[0]).toEqual({
          ok: true,
          result: {
            type: "status",
            pid: 12345,
            startedAt: "2026-12-29T12:00:00.000Z",
            services: [
              { name: "cron", type: "cron", state: "ready", reason: null },
            ],
            activeRuns: [],
          },
        });
        expect(responses[1]).toMatchObject({
          ok: true,
          result: { type: "runs", runs: [{ trigger: "heartbeat" }] },
        });
        expect(responses[2]).toEqual({
          ok: true,
          result: {
            type: "cancel",
            runId: "01940000-0000-7000-8000-000000000001",
            status: "cancelled",
            reason: null,
          },
        });
        expect(responses[3]).toEqual({
          ok: true,
          result: {
            type: "cancel",
            runId: "missing",
            status: "not_found",
            reason: "Unknown run ID.",
          },
        });
        expect(responses[4]).toEqual({
          ok: true,
          result: { type: "reload", reloaded: true, generation: 2 },
        });
        expect(responses[5]).toEqual({
          ok: true,
          result: {
            type: "stop",
            stopped: true,
            timedOut: false,
            reason: null,
          },
        });

        yield* Scope.close(scope, Exit.void);
        expect(existsSync(socketPath)).toBe(false);
      }),
    );
  });

  test("rejects existing permissive parent directory without chmodding it", () => {
    const base = makeTempDir();
    const openDir = join(base, "open-dir");
    mkdirSync(openDir, { mode: 0o755 });
    chmodSync(openDir, 0o755);
    const socketPath = join(openDir, "daemon.sock");

    return runScoped(
      Effect.gen(function* () {
        const error = yield* startIpcServer({
          socketPath,
          handler: defaultHandler,
        }).pipe(Effect.flip);
        expect(error._tag).toBe("IpcUnavailable");
        expect(statSync(openDir).mode & 0o777).toBe(0o755);
        expect(existsSync(socketPath)).toBe(false);
      }),
    );
  });

  test("rejects symlink parent directory without modifying its target", () => {
    const base = makeTempDir();
    const targetDir = join(base, "real-dir");
    mkdirSync(targetDir, { mode: 0o755 });
    chmodSync(targetDir, 0o755);
    const linkDir = join(base, "link-dir");
    symlinkSync(targetDir, linkDir);
    const socketPath = join(linkDir, "daemon.sock");

    return runScoped(
      Effect.gen(function* () {
        const serverErr = yield* startIpcServer({
          socketPath,
          handler: defaultHandler,
        }).pipe(Effect.flip);
        expect(serverErr._tag).toBe("IpcUnavailable");
        expect(statSync(targetDir).mode & 0o777).toBe(0o755);

        const clientErr = yield* sendIpcRequest(
          { type: "status" },
          { socketPath },
        ).pipe(Effect.flip);
        expect(clientErr._tag).toBe("IpcUnavailable");
      }),
    );
  });

  test("client validates socket permissions, symlink status, and parent directory mode", () => {
    const base = makeTempDir();
    const socketPath = join(base, "daemon.sock");
    const linkPath = join(base, "link.sock");

    return runScoped(
      Effect.gen(function* () {
        yield* startIpcServer({ socketPath, handler: defaultHandler });

        chmodSync(socketPath, 0o644);
        const wideSocketErr = yield* sendIpcRequest(
          { type: "status" },
          { socketPath },
        ).pipe(Effect.flip);
        expect(wideSocketErr._tag).toBe("IpcUnavailable");

        chmodSync(socketPath, 0o600);
        symlinkSync(socketPath, linkPath);
        const symlinkErr = yield* sendIpcRequest(
          { type: "status" },
          { socketPath: linkPath },
        ).pipe(Effect.flip);
        expect(symlinkErr._tag).toBe("IpcUnavailable");

        chmodSync(base, 0o755);
        const wideDirErr = yield* sendIpcRequest(
          { type: "status" },
          { socketPath },
        ).pipe(Effect.flip);
        expect(wideDirErr._tag).toBe("IpcUnavailable");
        expect(statSync(base).mode & 0o777).toBe(0o755);
      }),
    );
  });

  test("refuses to clobber a live daemon socket and leaves it running", () => {
    const socketPath = join(makeTempDir(), "daemon.sock");

    return runScoped(
      Effect.gen(function* () {
        yield* startIpcServer({ socketPath, handler: defaultHandler });

        const second = yield* startIpcServer({
          socketPath,
          handler: defaultHandler,
        }).pipe(Effect.flip);
        expect(second._tag).toBe("IpcSocketInUse");

        const status = yield* sendIpcRequest(
          { type: "status" },
          { socketPath },
        );
        expect(status.ok).toBe(true);
      }),
    );
  });

  test("replaces a stale socket file left by a crashed daemon", () => {
    const socketPath = join(makeTempDir(), "daemon.sock");

    return runScoped(
      Effect.gen(function* () {
        yield* Effect.promise(() => spawnStaleSocket(socketPath));

        expect(existsSync(socketPath)).toBe(true);
        expect(statSync(socketPath).isSocket()).toBe(true);

        yield* startIpcServer({ socketPath, handler: defaultHandler });
        const response = yield* sendIpcRequest(
          { type: "status" },
          { socketPath },
        );
        expect(response.ok).toBe(true);
      }),
    );
  });

  test("does not replace a socket whose probe fails without ECONNREFUSED", () => {
    const socketPath = join(makeTempDir(), "daemon.sock");

    return runScoped(
      Effect.gen(function* () {
        yield* Effect.promise(() => spawnStaleSocket(socketPath));
        chmodSync(socketPath, 0o000);

        const uid = typeof process.getuid === "function" ? process.getuid() : 0;
        if (uid === 0) {
          // Root bypasses mode 0000 permission checks; skip assertion cleanly.
          return;
        }

        const error = yield* startIpcServer({
          socketPath,
          handler: defaultHandler,
        }).pipe(Effect.flip);
        expect(error._tag).toBe("IpcUnavailable");
        expect(existsSync(socketPath)).toBe(true);
        expect(lstatSync(socketPath).isSocket()).toBe(true);
      }),
    );
  });

  test("does not unlink a socket path replaced after server startup", () => {
    const socketPath = join(makeTempDir(), "daemon.sock");

    return runScoped(
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        yield* startIpcServer({ socketPath, handler: defaultHandler }).pipe(
          Scope.provide(scope),
        );

        // Simulate external replacement of the path with a different file.
        rmSync(socketPath);
        writeFileSync(socketPath, "replacement");

        yield* Scope.close(scope, Exit.void);
        expect(existsSync(socketPath)).toBe(true);
        expect(lstatSync(socketPath).isFile()).toBe(true);
      }),
    );
  });

  test("refuses to unlink a regular file at the socket path", () => {
    const socketPath = join(makeTempDir(), "daemon.sock");
    writeFileSync(socketPath, "not a socket");

    return runScoped(
      Effect.gen(function* () {
        const error = yield* startIpcServer({
          socketPath,
          handler: defaultHandler,
        }).pipe(Effect.flip);
        expect(error._tag).toBe("IpcUnavailable");
        expect(existsSync(socketPath)).toBe(true);
      }),
    );
  });

  test("rejects excess properties, unknown request types, and invalid JSON", () => {
    const socketPath = join(makeTempDir(), "daemon.sock");

    return runScoped(
      Effect.gen(function* () {
        yield* startIpcServer({ socketPath, handler: defaultHandler });

        const excess = yield* Effect.promise(() =>
          sendRawLine(socketPath, '{"type":"status","extra":true}\n'),
        );
        expect(decodeUnknownJson(excess)).toMatchObject({
          ok: false,
          error: { code: "invalid_request" },
        });

        const unknown = yield* Effect.promise(() =>
          sendRawLine(socketPath, '{"type":"exec","cmd":"id"}\n'),
        );
        expect(decodeUnknownJson(unknown)).toMatchObject({
          ok: false,
          error: { code: "invalid_request" },
        });

        const badJson = yield* Effect.promise(() =>
          sendRawLine(socketPath, "{not-json}\n"),
        );
        expect(decodeUnknownJson(badJson)).toMatchObject({
          ok: false,
          error: { code: "invalid_request" },
        });
      }),
    );
  });

  test("rejects oversized request lines and keeps serving later requests", () => {
    const socketPath = join(makeTempDir(), "daemon.sock");

    return runScoped(
      Effect.gen(function* () {
        yield* startIpcServer({
          socketPath,
          handler: defaultHandler,
          maxLineBytes: 64,
        });

        const oversized = `{"type":"cancel","runId":"${"a".repeat(128)}"}\n`;
        const line = yield* Effect.promise(() =>
          sendRawLine(socketPath, oversized),
        );
        expect(decodeUnknownJson(line)).toMatchObject({
          ok: false,
          error: { code: "invalid_request" },
        });

        const ok = yield* sendIpcRequest({ type: "status" }, { socketPath });
        expect(ok.ok).toBe(true);
      }),
    );
  });

  test("returns typed handler error and bounds slow handler timeout", () => {
    const socketPath = join(makeTempDir(), "daemon.sock");
    const handler: IpcHandler = (request) => {
      if (request.type === "reload") {
        return Effect.fail({
          code: "reload_failed",
          message: "Candidate config invalid.",
        });
      }
      if (request.type === "stop") {
        return Effect.never;
      }
      return defaultHandler(request);
    };

    return runScoped(
      Effect.gen(function* () {
        yield* startIpcServer({
          socketPath,
          handler,
          handlerTimeout: "50 millis",
        });

        const reload = yield* sendIpcRequest(
          { type: "reload" },
          { socketPath },
        );
        expect(reload).toEqual({
          ok: false,
          error: {
            code: "reload_failed",
            message: "Candidate config invalid.",
          },
        });

        const timedOut = yield* sendIpcRequest(
          { type: "stop" },
          { socketPath, timeout: "1 second" },
        );
        expect(timedOut).toEqual({
          ok: false,
          error: {
            code: "timeout",
            message: "Daemon control request timed out.",
          },
        });
      }),
    );
  });

  test("rejects overly long Unix socket paths", () => {
    const over = `/${"a".repeat(MAX_UNIX_SOCKET_PATH_BYTES + 1)}`;
    expect(Buffer.byteLength(over, "utf8")).toBeGreaterThan(
      MAX_UNIX_SOCKET_PATH_BYTES,
    );

    return runScoped(
      Effect.gen(function* () {
        const serverErr = yield* startIpcServer({
          socketPath: over,
          handler: defaultHandler,
        }).pipe(Effect.flip);
        expect(serverErr._tag).toBe("IpcPathTooLong");

        const clientErr = yield* sendIpcRequest(
          { type: "status" },
          { socketPath: over },
        ).pipe(Effect.flip);
        expect(clientErr._tag).toBe("IpcPathTooLong");
      }),
    );
  });

  test("client fails with IpcUnavailable on missing socket and IpcTimeout on hanging server", () => {
    const missing = join(makeTempDir(), "missing.sock");
    const slow = join(makeTempDir(), "slow.sock");

    return runScoped(
      Effect.gen(function* () {
        const missingErr = yield* sendIpcRequest(
          { type: "status" },
          { socketPath: missing },
        ).pipe(Effect.flip);
        expect(missingErr._tag).toBe("IpcUnavailable");

        yield* startIpcServer({
          socketPath: slow,
          handler: () => Effect.never,
          handlerTimeout: "2 seconds",
        });

        const timeoutErr = yield* sendIpcRequest(
          { type: "status" },
          { socketPath: slow, timeout: "50 millis" },
        ).pipe(Effect.flip);
        expect(timeoutErr._tag).toBe("IpcTimeout");
      }),
    );
  });
});
