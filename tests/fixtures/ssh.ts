import { expect } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addFor } from "./add.ts";
import { runAbility } from "./run.ts";

const MAIN = fileURLToPath(
  new URL("../../packages/cli/src/main.ts", import.meta.url),
);
// It runs only with its full path.
export const SSHD = Bun.which("sshd", {
  PATH: "/usr/sbin:/usr/bin:/usr/local/sbin",
});

/** A port that is free now. */
const freePort = () => {
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data: () => {} },
  });
  listener.stop();
  return listener.port;
};

export interface CallResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
}

export interface SshServer {
  readonly folder: string;
  readonly keyIn: (name: string, type?: string) => string;
  readonly here: (
    name: string,
    more?: Readonly<Record<string, unknown>>,
  ) => Record<string, unknown>;
  /** Run an ability as an agent does, and fail this test if Suco failed. */
  readonly run: (
    ability: string,
    input: Readonly<Record<string, unknown>>,
  ) => unknown;
  readonly call: (
    ability: string,
    input: Readonly<Record<string, unknown>>,
  ) => CallResult;
  /** The same in the process of the test, where the time goes this many times faster. */
  readonly runHere: (
    ability: string,
    input: Readonly<Record<string, unknown>>,
    speed: number,
  ) => Promise<unknown>;
  readonly stop: () => void;
}

/** Start an SSH server on this computer, for a user with the `ssh` abilities. */
export const startSshServer = async (): Promise<SshServer | undefined> => {
  if (SSHD === null) {
    return undefined;
  }
  const port = freePort();
  // Each path here and there has a space.
  const folder = mkdtempSync(join(tmpdir(), "s ssh-"));
  addFor(folder, "ssh");
  mkdirSync(join(folder, "far away"));
  await Bun.write(join(folder, "far"), "keep");
  const keyIn = (name: string, type = "ed25519") => {
    const path = join(folder, name);
    Bun.spawnSync(["ssh-keygen", "-q", "-t", type, "-N", "", "-f", path]);
    return readFileSync(`${path}.pub`, "utf8").split(" ").slice(0, 2).join(" ");
  };
  const hostKey = keyIn("host");
  await Bun.write(join(folder, "trusted"), `suco-host ${hostKey}\n`);
  // The settings of a user, that try to get around what the ability asks for. `ssh` takes the
  // home folder from the system and not from HOME, so without this the tests would use the real one.
  await Bun.write(
    join(folder, "client"),
    [
      `UserKnownHostsFile "${folder}/known"`,
      "ControlMaster auto",
      `ControlPath "${folder}/mux"`,
      "ControlPersist 5",
      "RequestTTY force",
      "RemoteCommand echo another",
      `KnownHostsCommand "/bin/cat" "${folder}/trusted"`,
      "Host localhost",
      "StrictHostKeyChecking no",
      "",
    ].join("\n"),
  );
  const ssh = Bun.which("ssh") ?? "";
  await Bun.write(
    join(folder, "bin/ssh"),
    `#!/bin/sh\nexec '${ssh}' -F '${folder}/client' "$@"\n`,
  );
  chmodSync(join(folder, "bin/ssh"), 0o700);
  // `ssh` would ask this program if it can trust a host.
  await Bun.write(join(folder, "yes"), "#!/bin/sh\necho yes\n");
  chmodSync(join(folder, "yes"), 0o700);
  await Bun.write(join(folder, "allowed"), `${keyIn("user")}\n`);
  const config = join(folder, "config");
  await Bun.write(
    config,
    [
      `Port ${String(port)}`,
      "ListenAddress 127.0.0.1",
      `HostKey "${folder}/host"`,
      `AuthorizedKeysFile "${folder}/allowed"`,
      `SetEnv "TMPDIR=${folder}/far away"`,
      "PidFile none",
      "UsePAM no",
      "StrictModes no",
      "PasswordAuthentication no",
      "",
    ].join("\n"),
  );
  const server = Bun.spawn([SSHD, "-D", "-e", "-f", config], {
    stdout: "ignore",
    stderr: "ignore",
  });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    const { exitCode } = Bun.spawnSync([
      "ssh-keyscan",
      "-p",
      String(port),
      "127.0.0.1",
    ]);
    if (exitCode === 0) {
      ready = true;
      break;
    }
    await Bun.sleep(50);
  }
  if (!ready) {
    server.kill();
    rmSync(folder, { recursive: true, force: true });
    throw new Error("The SSH server did not start");
  }
  const here = (
    name: string,
    more: Readonly<Record<string, unknown>> = {},
  ) => ({
    name,
    address: "127.0.0.1",
    port,
    user: userInfo().username,
    identityFile: join(folder, "user"),
    ...more,
  });
  const env = {
    PATH: `${folder}/bin:${process.env["PATH"] ?? ""}`,
    HOME: folder,
    TMPDIR: folder,
    SUCO_DATA: "memory",
    SSH_ASKPASS: join(folder, "yes"),
    SSH_ASKPASS_REQUIRE: "force",
  };
  const call = (
    ability: string,
    input: Readonly<Record<string, unknown>>,
  ): CallResult => {
    const { stdout, stderr, exitCode } = Bun.spawnSync(
      [process.execPath, MAIN, "run", ability, "--input", "-"],
      {
        cwd: folder,
        env,
        stdin: new TextEncoder().encode(JSON.stringify(input)),
      },
    );
    return {
      stdout: String(stdout),
      stderr: String(stderr),
      exitCode,
    };
  };
  const run = (ability: string, input: Readonly<Record<string, unknown>>) => {
    const { stdout, stderr, exitCode } = call(ability, input);
    expect({ stderr, exitCode }).toEqual({ stderr: "", exitCode: 0 });
    const output: unknown = JSON.parse(stdout);
    return output;
  };
  return {
    folder,
    keyIn,
    here,
    run,
    call,
    runHere: async (ability, input, speed) =>
      (await runAbility(ability, input, { folder, env, speed })).output,
    stop: () => {
      server.kill();
      rmSync(folder, { recursive: true, force: true });
    },
  };
};
