import { expect, test } from "bun:test";
import { BunServices } from "@effect/platform-bun";
import {
  Effect,
  FileSystem,
  Layer,
  PlatformError,
  Redacted,
  Sink,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  buildDaemonCommand,
  escapeSystemdArg,
  escapeSystemdEnv,
  escapeXml,
  LAUNCHD_LABEL,
  LAUNCHD_PLIST_NAME,
  makeOsServiceManager,
  renderLaunchdPlist,
  renderSystemdUnit,
  SYSTEMD_UNIT_NAME,
} from "../src/internal/os-service.ts";

interface RecordedCall {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

interface MockReply {
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly spawnError?: string;
}

const makeMockSpawner = (handler: (call: RecordedCall) => MockReply) => {
  const calls: Array<RecordedCall> = [];
  const spawner = ChildProcessSpawner.make((command) => {
    const std: RecordedCall = ChildProcess.isStandardCommand(command)
      ? {
          command: command.command,
          args: command.args.map((arg) =>
            typeof arg === "string" ? arg : Redacted.value(arg),
          ),
        }
      : { command: "<pipeline>", args: [] };
    calls.push(std);
    const reply = handler(std);
    if (reply.spawnError !== undefined) {
      return Effect.fail(
        // oxlint-disable-next-line effecttsgo/unstable-api-usage -- the Effect version is pinned
        PlatformError.systemError({
          _tag: "NotFound",
          module: "ChildProcess",
          method: "spawn",
          description: reply.spawnError,
        }),
      );
    }
    const stdoutBytes = new TextEncoder().encode(reply.stdout ?? "");
    const stderrBytes = new TextEncoder().encode(reply.stderr ?? "");
    const exitCode = reply.exitCode ?? 0;
    const handle = ChildProcessSpawner.makeHandle({
      pid: ChildProcessSpawner.ProcessId(4242),
      exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
      exitStatus: Effect.succeed({
        _tag: "Exited",
        code: ChildProcessSpawner.ExitCode(exitCode),
      }),
      isRunning: Effect.succeed(false),
      kill: () => Effect.void,
      stdin: Sink.drain,
      stdout:
        stdoutBytes.byteLength === 0 ? Stream.empty : Stream.make(stdoutBytes),
      stderr:
        stderrBytes.byteLength === 0 ? Stream.empty : Stream.make(stderrBytes),
      all: Stream.empty,
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
      unref: Effect.succeed(Effect.void),
    });
    return Effect.succeed(handle);
  });
  return {
    calls,
    layer: Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
  };
};

const withTempHome = <A, E, R>(use: (home: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "suco-os-svc-" });
    return yield* use(home);
  }).pipe(Effect.scoped);

test("escapes arguments for systemd and launchd XML safely", () => {
  expect(escapeSystemdArg('/opt/my dir/100% "suco" $HOME\\bin')).toBe(
    '"/opt/my dir/100%% \\"suco\\" $$HOME\\\\bin"',
  );
  expect(escapeSystemdEnv('SUCO_DATA=/opt/100% "suco" $data\\dir')).toBe(
    '"SUCO_DATA=/opt/100%% \\"suco\\" $data\\\\dir"',
  );
  expect(escapeXml(`a & b <c> "d" 'e'`)).toBe(
    "a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;",
  );

  const compiledCmd = buildDaemonCommand({
    executable: "/usr/local/bin/suco",
    configPath: "/home/u/.config/suco/daemon.yaml",
    socketPath: "/tmp/suco/daemon.sock",
  });
  expect(compiledCmd).toEqual([
    "/usr/local/bin/suco",
    "daemon",
    "run",
    "--config",
    "/home/u/.config/suco/daemon.yaml",
    "--socket",
    "/tmp/suco/daemon.sock",
  ]);

  const sourceCmd = buildDaemonCommand({
    executable: "/usr/bin/bun",
    entrypoint: "/home/u/suco/packages/cli/src/main.ts",
  });
  expect(sourceCmd).toEqual([
    "/usr/bin/bun",
    "/home/u/suco/packages/cli/src/main.ts",
    "daemon",
    "run",
  ]);

  const customEnv = {
    XDG_CONFIG_HOME: '/opt/my config/100%/$cfg "a"',
    XDG_STATE_HOME: "/opt/my state/$st & data",
    SUCO_DATA: "/opt/suco data/<private>",
  };
  const unit = renderSystemdUnit(sourceCmd, customEnv);
  expect(unit).toContain("UMask=0077");
  expect(unit).toContain(
    'ExecStart="/usr/bin/bun" "/home/u/suco/packages/cli/src/main.ts" "daemon" "run"',
  );
  expect(unit).toContain('Environment="SUCO_DATA=/opt/suco data/<private>"');
  expect(unit).toContain(
    'Environment="XDG_CONFIG_HOME=/opt/my config/100%%/$cfg \\"a\\""',
  );
  expect(unit).toContain(
    'Environment="XDG_STATE_HOME=/opt/my state/$st & data"',
  );

  const plist = renderLaunchdPlist(
    compiledCmd,
    "/Users/u/Library/Logs/suco.daemon.log",
    customEnv,
  );
  expect(plist).toContain(`<string>${LAUNCHD_LABEL}</string>`);
  expect(plist).toContain("<key>RunAtLoad</key>");
  expect(plist).toContain("<key>SuccessfulExit</key>");
  expect(plist).toContain("<integer>63</integer>");
  expect(plist).toContain("<key>EnvironmentVariables</key>");
  expect(plist).toContain("<key>SUCO_DATA</key>");
  expect(plist).toContain("<string>/opt/suco data/&lt;private&gt;</string>");
  expect(plist).toContain("<key>XDG_CONFIG_HOME</key>");
  expect(plist).toContain(
    "<string>/opt/my config/100%/$cfg &quot;a&quot;</string>",
  );
  expect(plist).toContain("<key>XDG_STATE_HOME</key>");
  expect(plist).toContain("<string>/opt/my state/$st &amp; data</string>");
});

test("rejects unsupported platforms explicitly", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        makeOsServiceManager({ platform: "win32" }),
      );
      expect(error._tag).toBe("OsServiceError");
      expect(error.platform).toBe("win32");
      expect(error.reason).toContain("Unsupported platform");
    }).pipe(Effect.provide(BunServices.layer)),
  ));

test("linux systemd full idempotent lifecycle respects XDG_CONFIG_HOME and preserves linger", () => {
  let enabled = false;
  let activeState = "inactive";
  let mainPid = 0;
  const linger = "yes";
  const mock = makeMockSpawner(({ command, args }) => {
    if (command === "loginctl") {
      return { stdout: `${linger}\n` };
    }
    if (command === "systemctl" && args[0] === "--user") {
      const sub = args[1];
      if (sub === "daemon-reload") {
        return {};
      }
      if (sub === "enable") {
        enabled = true;
        return {};
      }
      if (sub === "disable") {
        enabled = false;
        return {};
      }
      if (sub === "is-enabled") {
        return enabled
          ? { stdout: "enabled\n" }
          : { exitCode: 1, stdout: "disabled\n" };
      }
      if (sub === "show") {
        return {
          stdout: `ActiveState=${activeState}\nMainPID=${String(mainPid)}\n`,
        };
      }
      if (sub === "start") {
        activeState = "active";
        mainPid = 9001;
        return {};
      }
      if (sub === "stop") {
        activeState = "inactive";
        mainPid = 0;
        return {};
      }
    }
    return { exitCode: 1, stderr: `unexpected ${command} ${args.join(" ")}` };
  });

  const layer = Layer.mergeAll(BunServices.layer, mock.layer);
  return Effect.runPromise(
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const xdg = `${home}/custom-xdg`;
        const customEnv = {
          XDG_CONFIG_HOME: xdg,
          XDG_STATE_HOME: `${home}/custom-state/$st`,
          SUCO_DATA: `${home}/custom-data`,
        };
        const svc = yield* makeOsServiceManager({
          platform: "linux",
          home,
          xdgConfigHome: xdg,
          user: "alice",
          environment: customEnv,
        });
        expect(svc.path).toBe(`${xdg}/systemd/user/${SYSTEMD_UNIT_NAME}`);

        const cmd = buildDaemonCommand({
          executable: "/usr/bin/bun",
          entrypoint: "/opt/my suco/main.ts",
          configPath: `${xdg}/suco/daemon.yaml`,
        });

        // Install twice -> second is idempotent no-op
        expect((yield* svc.install(cmd)).changed).toBe(true);
        const unitContent = yield* fs.readFileString(svc.path);
        expect(unitContent).toContain(`Environment="XDG_CONFIG_HOME=${xdg}"`);
        expect(unitContent).toContain(
          `Environment="XDG_STATE_HOME=${home}/custom-state/$st"`,
        );
        expect(unitContent).toContain(
          `Environment="SUCO_DATA=${home}/custom-data"`,
        );
        const stat = yield* fs.stat(svc.path);
        expect(stat.mode & 0o777).toBe(0o600);
        const callsAfterFirstInstall = mock.calls.length;
        expect((yield* svc.install(cmd)).changed).toBe(false);
        expect(
          mock.calls.slice(callsAfterFirstInstall).map((c) => c.args[1]),
        ).toEqual(["is-enabled"]);

        // Start twice
        expect((yield* svc.start).changed).toBe(true);
        expect((yield* svc.start).changed).toBe(false);

        // Status reports running + read-only linger
        const st = yield* svc.status;
        expect(st).toMatchObject({
          platform: "linux",
          installed: true,
          enabled: true,
          running: true,
          linger: "enabled",
          pid: 9001,
          state: "active",
        });

        // Stop twice
        expect((yield* svc.stop).changed).toBe(true);
        expect((yield* svc.stop).changed).toBe(false);

        // Remove twice; never calls loginctl enable-linger / disable-linger
        expect((yield* svc.remove).changed).toBe(true);
        expect(yield* fs.exists(svc.path)).toBe(false);
        expect((yield* svc.remove).changed).toBe(false);
        expect(
          mock.calls.some(
            (c) =>
              c.command === "loginctl" &&
              (c.args.includes("enable-linger") ||
                c.args.includes("disable-linger")),
          ),
        ).toBe(false);
        expect(linger).toBe("yes");
      }),
    ).pipe(Effect.provide(layer)),
  );
});

test("linux systemd refuses to overwrite or remove an unrelated unit file", () => {
  const mock = makeMockSpawner(() => ({
    exitCode: 1,
    stderr: "should not run",
  }));
  const layer = Layer.mergeAll(BunServices.layer, mock.layer);
  return Effect.runPromise(
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const unitDir = `${home}/.config/systemd/user`;
        const unitPath = `${unitDir}/${SYSTEMD_UNIT_NAME}`;
        yield* fs.makeDirectory(unitDir, { recursive: true });
        yield* fs.writeFileString(
          unitPath,
          "[Unit]\nDescription=User custom unit\n",
        );

        const svc = yield* makeOsServiceManager({
          platform: "linux",
          home,
          xdgConfigHome: `${home}/.config`,
        });
        const installErr = yield* Effect.flip(
          svc.install(["/usr/local/bin/suco", "daemon", "run"]),
        );
        expect(installErr.reason).toContain("not a Suco-managed");
        const removeErr = yield* Effect.flip(svc.remove);
        expect(removeErr.reason).toContain("not a Suco-managed");
        expect(yield* fs.readFileString(unitPath)).toContain(
          "User custom unit",
        );
        expect(mock.calls).toEqual([]);
      }),
    ).pipe(Effect.provide(layer)),
  );
});

test("linux systemd surfaces command failures cleanly", () => {
  const mock = makeMockSpawner(({ args }) =>
    args[1] === "enable"
      ? { exitCode: 1, stderr: "Failed to enable unit" }
      : {},
  );
  const layer = Layer.mergeAll(BunServices.layer, mock.layer);
  return Effect.runPromise(
    withTempHome((home) =>
      Effect.gen(function* () {
        const svc = yield* makeOsServiceManager({
          platform: "linux",
          home,
          xdgConfigHome: `${home}/.config`,
        });
        const err = yield* Effect.flip(
          svc.install(["/usr/local/bin/suco", "daemon", "run"]),
        );
        expect(err._tag).toBe("OsServiceError");
        expect(err.operation).toBe("install");
        expect(err.reason).toContain("Failed to enable unit");
      }),
    ).pipe(Effect.provide(layer)),
  );
});

test("macos launchd full idempotent lifecycle validates plist and respects Aqua session", () => {
  let loaded = false;
  let pid: number | undefined;
  let lastExitCode: number | undefined;
  const mock = makeMockSpawner(({ command, args }) => {
    if (command === "id" && args[0] === "-u") {
      return { stdout: "501\n" };
    }
    if (command === "plutil" && args[0] === "-lint") {
      return { stdout: `${args[1]}: OK\n` };
    }
    if (command === "launchctl") {
      const sub = args[0];
      if (sub === "managername") {
        return { stdout: "Aqua\n" };
      }
      if (sub === "print-disabled") {
        return { stdout: '"suco.daemon" => enabled\n' };
      }
      if (sub === "list") {
        const row = loaded
          ? `${pid ?? "-"} ${lastExitCode ?? "-"} ${LAUNCHD_LABEL}\n`
          : "";
        return { stdout: `PID\tStatus\tLabel\n${row}` };
      }
      if (sub === "bootstrap") {
        loaded = true;
        pid = 777;
        lastExitCode = 0;
        return {};
      }
      if (sub === "bootout") {
        loaded = false;
        pid = undefined;
        return {};
      }
    }
    return { exitCode: 1, stderr: `unexpected ${command} ${args.join(" ")}` };
  });

  const layer = Layer.mergeAll(BunServices.layer, mock.layer);
  return Effect.runPromise(
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const customEnv = {
          XDG_CONFIG_HOME: `${home}/custom-cfg`,
          XDG_STATE_HOME: `${home}/custom-state & data`,
          SUCO_DATA: `${home}/custom-data`,
        };
        const svc = yield* makeOsServiceManager({
          platform: "darwin",
          home,
          environment: customEnv,
        });
        expect(svc.path).toBe(
          `${home}/Library/LaunchAgents/${LAUNCHD_PLIST_NAME}`,
        );

        const cmd = buildDaemonCommand({
          executable: "/opt/suco/suco",
          configPath: `${home}/.config/suco/daemon.yaml`,
        });

        expect((yield* svc.install(cmd)).changed).toBe(true);
        const plistContent = yield* fs.readFileString(svc.path);
        expect(plistContent).toContain("<key>EnvironmentVariables</key>");
        expect(plistContent).toContain(`<string>${home}/custom-cfg</string>`);
        expect(plistContent).toContain(
          `<string>${home}/custom-state &amp; data</string>`,
        );
        expect(plistContent).toContain(`<string>${home}/custom-data</string>`);
        const stat = yield* fs.stat(svc.path);
        expect(stat.mode & 0o777).toBe(0o600);
        expect(
          mock.calls.some(
            (c) => c.command === "plutil" && c.args[0] === "-lint",
          ),
        ).toBe(true);
        expect((yield* svc.install(cmd)).changed).toBe(false);

        expect((yield* svc.start).changed).toBe(true);
        expect((yield* svc.start).changed).toBe(false);

        const st = yield* svc.status;
        expect(st).toMatchObject({
          platform: "darwin",
          label: LAUNCHD_LABEL,
          installed: true,
          enabled: true,
          running: true,
          linger: "not_applicable",
          pid: 777,
          lastExitCode: 0,
        });

        expect((yield* svc.stop).changed).toBe(true);
        expect((yield* svc.stop).changed).toBe(false);

        expect((yield* svc.remove).changed).toBe(true);
        expect(yield* fs.exists(svc.path)).toBe(false);
        expect((yield* svc.remove).changed).toBe(false);
      }),
    ).pipe(Effect.provide(layer)),
  );
});

test("linux systemd rejects invalid environment variable keys and control chars", () => {
  const mock = makeMockSpawner(() => ({
    exitCode: 1,
    stderr: "should not run",
  }));
  const layer = Layer.mergeAll(BunServices.layer, mock.layer);
  return Effect.runPromise(
    withTempHome((home) =>
      Effect.gen(function* () {
        const badKey = yield* makeOsServiceManager({
          platform: "linux",
          home,
          environment: { "BAD-KEY": "1" },
        });
        const keyErr = yield* Effect.flip(
          badKey.install(["/usr/local/bin/suco", "daemon", "run"]),
        );
        expect(keyErr.reason).toContain("Invalid environment variable name");

        const badVal = yield* makeOsServiceManager({
          platform: "linux",
          home,
          environment: { SUCO_DATA: "/tmp/a\nExecStart=/bin/sh" },
        });
        const valErr = yield* Effect.flip(
          badVal.install(["/usr/local/bin/suco", "daemon", "run"]),
        );
        expect(valErr.reason).toContain("NUL or newline");
        expect(mock.calls).toEqual([]);
      }),
    ).pipe(Effect.provide(layer)),
  );
});

test("macos launchd rejects non-Aqua sessions and unrelated plists", () => {
  let session = "Background";
  const mock = makeMockSpawner(({ command, args }) =>
    command === "launchctl" && args[0] === "managername"
      ? { stdout: `${session}\n` }
      : { exitCode: 1, stderr: "unexpected" },
  );
  const layer = Layer.mergeAll(BunServices.layer, mock.layer);
  return Effect.runPromise(
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const svc = yield* makeOsServiceManager({ platform: "darwin", home });
        const sessionErr = yield* Effect.flip(
          svc.install(["/opt/suco/suco", "daemon", "run"]),
        );
        expect(sessionErr.reason).toContain("Aqua GUI session");

        session = "Aqua";
        const dir = `${home}/Library/LaunchAgents`;
        yield* fs.makeDirectory(dir, { recursive: true });
        yield* fs.writeFileString(svc.path, "<plist><dict/></plist>");
        const ownErr = yield* Effect.flip(
          svc.install(["/opt/suco/suco", "daemon", "run"]),
        );
        expect(ownErr.reason).toContain("not a Suco-managed");
      }),
    ).pipe(Effect.provide(layer)),
  );
});
