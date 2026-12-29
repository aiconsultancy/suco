import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { sendIpcRequest, startIpcServer } from "suco/daemon";
import { here } from "../../../tests/fixtures/run.ts";

test("daemon stop reports incomplete cleanup on every attempt", () =>
  Effect.gen(function* () {
    const folder = mkdtempSync(join(tmpdir(), "sg-stop-"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => rmSync(folder, { recursive: true, force: true })),
    );
    yield* startIpcServer({
      socketPath: join(folder, "daemon.sock"),
      handler: () =>
        Effect.succeed({
          type: "stop",
          stopped: false,
          timedOut: true,
          reason: "One service still closing",
        }),
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = yield* Effect.promise(() =>
        here(["daemon", "stop"], {
          folder,
          env: { SUCO_DATA: folder, XDG_CONFIG_HOME: folder },
        }),
      );
      expect(response.exitCode).toBe(1);
      expect(response.stderr).toContain("shutdown_incomplete");
      expect(response.stderr).toContain("One service still closing");
    }
  }).pipe(Effect.scoped, Effect.runPromise));

test("only the socket owner loads services and reloads changed helpers", async () => {
  const folder = mkdtempSync(join(tmpdir(), "sg-"));
  const config = join(folder, "suco");
  const socketPath = join(folder, "daemon.sock");
  const marker = join(folder, "imported");
  const service = join(config, "services", "duplicate");
  const entry = fileURLToPath(new URL("../src/main.ts", import.meta.url));
  const args = [process.execPath, entry, "daemon", "run"];
  const env = {
    HOME: folder,
    SUCO_DATA: folder,
    XDG_CONFIG_HOME: folder,
    PATH: process.env["PATH"],
  };
  mkdirSync(service, { recursive: true });
  writeFileSync(join(config, "daemon.yaml"), "{}");
  writeFileSync(
    join(service, "service.ts"),
    `await Bun.write(${JSON.stringify(marker)}, "imported");`,
  );
  const first = Bun.spawn(args, {
    cwd: folder,
    env,
    stderr: "pipe",
    stdout: "ignore",
  });
  try {
    const end = performance.now() + 5000;
    while (
      !existsSync(socketPath) &&
      first.exitCode === null &&
      performance.now() < end
    ) {
      await Bun.sleep(10);
    }
    const status = () =>
      Effect.runPromise(sendIpcRequest({ type: "status" }, { socketPath }));
    expect(await status()).toMatchObject({
      ok: true,
      result: { pid: first.pid },
    });
    writeFileSync(
      join(config, "daemon.yaml"),
      "services: {second: {service: duplicate}}",
    );
    const second = Bun.spawnSync(args, { cwd: folder, env, timeout: 5000 });
    expect(second.exitCode).toBe(1);
    expect(second.stderr.toString()).toContain("IpcSocketInUse");
    expect(existsSync(marker)).toBe(false);
    const helper = join(service, "helper.ts");
    writeFileSync(
      join(service, "service.ts"),
      `import { Effect } from "effect";
       import { EventService } from "suco/services";
       import { appendFileSync } from "node:fs";
       import { revision } from "./helper.ts";
       export const service = EventService("duplicate", {
         description: "Records each service start", config: {}, events: { tick: {} },
       }).implement(() => Effect.sync(() => appendFileSync(${JSON.stringify(marker)}, revision)));`,
    );
    for (const revision of ["a", "a", "b"]) {
      writeFileSync(helper, `export const revision = "${revision}";`);
      const reload = await Effect.runPromise(
        sendIpcRequest({ type: "reload" }, { socketPath }),
      );
      expect(reload).toMatchObject({ ok: true, result: { reloaded: true } });
    }
    expect(readFileSync(marker, "utf8")).toBe("ab");
    expect(await status()).toMatchObject({
      ok: true,
      result: { pid: first.pid },
    });
    const stop = Bun.spawnSync([process.execPath, entry, "daemon", "stop"], {
      cwd: folder,
      env,
      timeout: 5000,
    });
    expect(stop.exitCode, stop.stderr.toString()).toBe(0);
    expect(stop.stdout.toString()).toContain('"stopped": true');
    expect(await first.exited).toBe(0);
    expect(existsSync(socketPath)).toBe(false);
  } finally {
    if (first.exitCode === null) {
      first.kill("SIGKILL");
    }
    await first.exited;
    rmSync(folder, { recursive: true, force: true });
  }
}, 15000);

test("service add and list work offline without importing user code", async () => {
  const folder = mkdtempSync(join(tmpdir(), "suco-services-"));
  const source = join(folder, "source");
  const service = join(source, "services", "sample");
  const marker = join(folder, "executed");
  const around = { folder, env: { XDG_CONFIG_HOME: join(folder, "cfg") } };
  try {
    mkdirSync(service, { recursive: true });
    writeFileSync(
      join(service, "service.ts"),
      `await Bun.write(${JSON.stringify(marker)}, "ran");`,
    );
    const added = await here(["service", "add", source, "sample"], around);
    expect(added.exitCode, added.stderr).toBe(0);
    const listed = await here(["service", "list"], around);
    expect(listed.exitCode, listed.stderr).toBe(0);
    expect(listed.stdout).toContain("sample");
    expect(listed.stdout).toContain("cron");
    expect(
      existsSync(
        join(folder, "cfg", "suco", "services", "sample", "service.ts"),
      ),
    ).toBe(true);
    expect(existsSync(marker)).toBe(false);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
