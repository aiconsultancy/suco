import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { RunOnHosts } from "../abilities/ssh/run-on-hosts/contract.ts";
import { SSHD, type SshServer, startSshServer } from "./fixtures/ssh.ts";

const decode = Schema.decodeUnknownSync(RunOnHosts.contract.output);

let server: SshServer | undefined;

beforeAll(async () => {
  server = await startSshServer();
});

afterAll(() => {
  server?.stop();
});

test.skipIf(SSHD === null)(
  "run-on-hosts asks before it trusts a new host, stops when the time is up, and leaves no file",
  async () => {
    const s = server;
    if (s === undefined) {
      return;
    }
    const { folder } = s;
    const run = async (
      host: Record<string, unknown>,
      more: object,
      speed = 1,
    ) => {
      const { results } = decode(
        await s.runHere("run-on-hosts", { hosts: [host], ...more }, speed),
      );
      return results[0];
    };
    const script = `echo "$0"; exit 4`;
    // One call as a program keeps the process and its exit path covered.
    expect(
      decode(s.run("run-on-hosts", { hosts: [s.here("new")], script }))
        .results[0],
    ).toMatchObject({
      ok: false,
      problem: "not reached",
    });
    const known = await run(s.here("new", { acceptNewHostKey: true }), {
      script,
    });
    expect(known).toMatchObject({ ok: false, exitCode: 4 });
    const file = known?.stdout.trim() ?? "";
    expect(file).toStartWith(`${folder}/far away/`);
    expect(existsSync(file)).toBe(false);
    // It knows the host now.
    expect(
      await run(s.here("new"), { script: "sleep 20", timeoutSeconds: 1 }, 10),
    ).toMatchObject({ ok: false, exitCode: null, problem: "time is up" });
  },
  60_000,
);

test.skipIf(SSHD === null)(
  "run-on-hosts gives what the script did on each host, and one that fails stops no other",
  async () => {
    const s = server;
    if (s === undefined) {
      return;
    }
    const { folder } = s;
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
      await s.runHere(
        "run-on-hosts",
        {
          hosts: [
            s.here("one", trusted),
            s.here("other key", {
              hostKeys: [s.keyIn("other")],
              acceptNewHostKey: true,
            }),
            // For this name, the user takes each key.
            s.here("other type", {
              address: "localhost",
              hostKeys: [s.keyIn("ecdsa", "ecdsa")],
            }),
            s.here("nobody there", { ...trusted, port: 1 }),
          ],
          script,
          okExitCodes: [0, 3],
        },
        1,
      ),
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
