import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { RunOnHosts } from "../abilities/ssh/run-on-hosts/contract.ts";
import { addFor } from "./fixtures/add.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
// It runs only with its full path.
const SSHD = Bun.which("sshd", { PATH: "/usr/sbin:/usr/bin:/usr/local/sbin" });
/** A port that is free now. */
const PORT = (() => {
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data: () => {} },
  });
  listener.stop();
  return listener.port;
})();

const decode = Schema.decodeUnknownSync(RunOnHosts.contract.output);

let folder = "";
let server: Bun.Subprocess | undefined;

const keyIn = (name: string, type = "ed25519") => {
  const path = join(folder, name);
  Bun.spawnSync(["ssh-keygen", "-q", "-t", type, "-N", "", "-f", path]);
  return readFileSync(`${path}.pub`, "utf8").split(" ").slice(0, 2).join(" ");
};

/** Run the ability as an agent does, with an SSH server on this computer. */
const runOnHosts = (input: Readonly<Record<string, unknown>>) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [process.execPath, MAIN, "run", "run-on-hosts", "--input", "-"],
    {
      cwd: folder,
      env: {
        PATH: `${folder}/bin:${process.env["PATH"] ?? ""}`,
        HOME: folder,
        TMPDIR: folder,
        SUCO_DATA: "memory",
        SSH_ASKPASS: join(folder, "yes"),
        SSH_ASKPASS_REQUIRE: "force",
      },
      stdin: new TextEncoder().encode(JSON.stringify(input)),
    },
  );
  expect({ stderr: String(stderr), exitCode }).toEqual({
    stderr: "",
    exitCode: 0,
  });
  const output: unknown = JSON.parse(String(stdout));
  return output;
};

const here = (name: string, more = {}) => ({
  name,
  address: "127.0.0.1",
  port: PORT,
  user: userInfo().username,
  identityFile: join(folder, "user"),
  ...more,
});

beforeAll(async () => {
  if (SSHD === null) {
    return;
  }
  // Each path here and there has a space.
  folder = mkdtempSync(join(tmpdir(), "s ssh-"));
  addFor(folder, "ssh");
  mkdirSync(join(folder, "far away"));
  await Bun.write(join(folder, "far"), "keep");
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
      `Port ${String(PORT)}`,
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
  server = Bun.spawn([SSHD, "-D", "-e", "-f", config], {
    stdout: "ignore",
    stderr: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    const { exitCode } = Bun.spawnSync([
      "ssh-keyscan",
      "-p",
      String(PORT),
      "127.0.0.1",
    ]);
    if (exitCode === 0) {
      return;
    }
    await Bun.sleep(50);
  }
});

afterAll(() => {
  server?.kill();
  if (folder !== "") {
    rmSync(folder, { recursive: true, force: true });
  }
});

test.skipIf(SSHD === null)(
  "run-on-hosts asks before it trusts a new host, stops when the time is up, and leaves no file",
  () => {
    const run = (host: ReturnType<typeof here>, more: object) => {
      const { results } = decode(runOnHosts({ hosts: [host], ...more }));
      return results[0];
    };
    const script = `echo "$0"; exit 4`;
    expect(run(here("new"), { script })).toMatchObject({
      ok: false,
      problem: "not reached",
    });
    const known = run(here("new", { acceptNewHostKey: true }), { script });
    expect(known).toMatchObject({ ok: false, exitCode: 4 });
    const file = known?.stdout.trim() ?? "";
    expect(file).toStartWith(`${folder}/far away/`);
    expect(existsSync(file)).toBe(false);
    // It knows the host now.
    expect(
      run(here("new"), { script: "sleep 20", timeoutSeconds: 1 }),
    ).toMatchObject({ ok: false, exitCode: null, problem: "time is up" });
  },
  60_000,
);

test.skipIf(SSHD === null)(
  "run-on-hosts gives what the script did on each host, and one that fails stops no other",
  () => {
    const trusted = {
      hostKeys: [
        readFileSync(`${folder}/host.pub`, "utf8")
          .split(" ")
          .slice(0, 2)
          .join(" "),
      ],
    };
    // A program that reads its stdin does not eat the script, and quotes stay as they are.
    const script = `cat\nprintf '%s\\n' "it's $((1 + 1))" 'a\\b "c"'\necho "$1$0" | grep -c / \necho bad >&2\nexit 3\n`;
    const stdout = `it's 2\na\\b "c"\n1\n`;
    expect(
      runOnHosts({
        hosts: [
          here("one", trusted),
          here("other key", {
            hostKeys: [keyIn("other")],
            acceptNewHostKey: true,
          }),
          // For this name, the user takes each key.
          here("other type", {
            address: "localhost",
            hostKeys: [keyIn("ecdsa", "ecdsa")],
          }),
          here("nobody there", { ...trusted, port: 1 }),
        ],
        script,
        okExitCodes: [0, 3],
      }),
    ).toEqual({
      results: [
        { name: "one", ok: true, exitCode: 3, stdout, stderr: "bad\n" },
        {
          name: "other key",
          ok: false,
          exitCode: null,
          stdout: "",
          stderr: expect.stringContaining("Host key verification failed"),
          problem: "not reached",
        },
        {
          name: "other type",
          ok: false,
          exitCode: null,
          stdout: "",
          stderr: expect.stringContaining("Host key verification failed"),
          problem: "not reached",
        },
        {
          name: "nobody there",
          ok: false,
          exitCode: null,
          stdout: "",
          stderr: expect.stringContaining("Connection refused"),
          problem: "not reached",
        },
      ],
      failed: ["other key", "other type", "nobody there"],
    });
    // Its own file is gone, and no other one.
    expect(readdirSync(join(folder, "far away"))).toHaveLength(1);
    expect(readFileSync(join(folder, "far"), "utf8")).toBe("keep");
  },
  30_000,
);
