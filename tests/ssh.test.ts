import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { copyScript, type PreparedFile } from "../abilities/ssh/_ssh/copy.ts";
import { WaitForHost } from "../abilities/ssh/wait-for-host/contract.ts";
import { SSHD, type SshServer, startSshServer } from "./fixtures/ssh.ts";

const decodeWait = Schema.decodeUnknownSync(WaitForHost.contract.output);
const ROOT = mkdtempSync(join(tmpdir(), "suco-copy-"));
let server: SshServer | undefined;
beforeAll(async () => {
  server = await startSshServer();
});
afterAll(() => {
  server?.stop();
  rmSync(ROOT, { recursive: true, force: true });
});

const read = (path: string) => readFileSync(path, "utf8");
const modeOf = (path: string) => (statSync(path).mode & 0o777).toString(8);
const program = (path: string, text: string) => {
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o700);
};
const base64 = (text: string) => Buffer.from(text).toString("base64");

/** A folder for the copies, and a function that runs the script as a server does. */
const setup = () => {
  const folder = mkdtempSync(join(ROOT, "a 'b' $c-"));
  const bin = mkdtempSync(join(ROOT, "bin-"));
  const at = (name: string) => join(folder, name);
  const run = (script: string) => {
    const { stdout } = Bun.spawnSync(["sh"], {
      stdin: new TextEncoder().encode(script),
      env: { PATH: `${bin}:${process.env["PATH"] ?? ""}` },
    });
    return String(stdout)
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const { status, reason } = JSON.parse(line);
        return `${status} ${Buffer.from(reason, "base64").toString()}`.trim();
      });
  };
  const prepared = (
    name: string,
    more: Partial<PreparedFile> = {},
  ): PreparedFile => ({
    destination: at(name),
    newMode: "640",
    contents: base64("new\n"),
    ...more,
  });
  const copy = (
    name: string,
    more: Partial<PreparedFile> = {},
    replace = false,
  ) => run(copyScript([prepared(name, more)], replace))[0];
  return { folder, bin, at, run, copy, prepared };
};

test("a copy sets the rights, and keeps other content and the rights that are there", () => {
  const { folder, at, copy } = setup();
  expect(copy("file")).toBe("written");
  expect([read(at("file")), modeOf(at("file"))]).toEqual(["new\n", "640"]);
  expect(copy("file")).toBe("unchanged");
  expect(copy("file", { mode: "0640" })).toBe("unchanged");
  expect(copy("file", { mode: "0600" })).toBe("written");
  expect(copy("file")).toBe("unchanged");
  expect(modeOf(at("file"))).toBe("600");

  const other = { contents: base64("other\n") };
  expect(copy("file", other)).toBe("kept");
  expect(read(at("file"))).toBe("new\n");
  expect(copy("file", other, true)).toBe("written");
  expect([read(at("file")), modeOf(at("file"))]).toEqual(["other\n", "600"]);
  expect(copy("file", { mode: "0755" }, true)).toBe("written");
  expect(modeOf(at("file"))).toBe("755");

  expect(copy("-it's $a file", { mode: "0400" })).toBe("written");
  expect(modeOf(at("-it's $a file"))).toBe("400");
  expect(copy("empty", { contents: "" })).toBe("written");
  expect(read(at("empty"))).toBe("");
  const long = "0123456789".repeat(1000);
  expect(copy("long", { contents: base64(long) })).toBe("written");
  expect(read(at("long"))).toBe(long);
  expect(readdirSync(folder)).toHaveLength(4);
});

const real = (name: string) => `exec '${Bun.which(name) ?? ""}' "$@"`;
test.each<
  [
    problem: string,
    reason: string,
    given: {
      name?: string;
      more?: Partial<PreparedFile>;
      before?: (at: (name: string) => string, bin: string) => void;
    },
  ]
>([
  ["its folder is missing", "is not there", { name: "none/file" }],
  [
    "a link is there",
    "is a symbolic link",
    { before: (at) => symlinkSync(at("target"), at("file")) },
  ],
  [
    "a folder is there",
    "is a folder",
    { before: (at) => mkdirSync(at("file")) },
  ],
  [
    "a pipe is there",
    "is not a normal file",
    { before: (at) => Bun.spawnSync(["mkfifo", at("file")]) },
  ],
  [
    "the rights are not known",
    "Cannot read the rights",
    {
      before: (at, bin) => {
        writeFileSync(at("file"), "old\n");
        program(join(bin, "stat"), "exit 1");
      },
    },
  ],
  [
    "the folder is closed",
    "ermission denied",
    {
      name: "closed/file",
      before: (at) => mkdirSync(at("closed"), { mode: 0o500 }),
    },
  ],
  ["the contents are wrong", "invalid", { more: { contents: "!!!!" } }],
  [
    "the file there cannot be read",
    "Cannot read the file",
    {
      before: (at) => writeFileSync(at("file"), "old\n", { mode: 0o000 }),
    },
  ],
  [
    "the rights cannot be set",
    "no chmod",
    {
      before: (_, bin) =>
        program(join(bin, "chmod"), "echo no chmod >&2; exit 1"),
    },
  ],
  [
    "the rights of the same content cannot be set",
    "no chmod",
    {
      more: { mode: "0600" },
      before: (at, bin) => {
        writeFileSync(at("file"), "new\n", { mode: 0o644 });
        program(join(bin, "chmod"), "echo no chmod >&2; exit 1");
      },
    },
  ],
  [
    "a folder comes while it works",
    "is a folder",
    {
      before: (at, bin) =>
        program(
          join(bin, "chmod"),
          `mkdir "${at("file").replaceAll("$", String.raw`\$`)}"; ${real("chmod")}`,
        ),
    },
  ],
  [
    "it cannot be moved",
    "no mv",
    { before: (_, bin) => program(join(bin, "mv"), "echo no mv >&2; exit 1") },
  ],
])("a copy changes nothing and goes on if %s", (_, reason, given) => {
  const { name = "file", more, before } = given;
  const { folder, bin, at, run, prepared } = setup();
  before?.(at, bin);
  const look = () => {
    const info = lstatSync(at(name), { throwIfNoEntry: false });
    return info && [info.ino, info.mode, info.size];
  };
  const old = look();
  const [first, second] = run(
    copyScript([prepared(name, more), prepared("next")], true),
  );
  expect(first).toStartWith("failed ");
  expect(first).toContain(reason);
  if (old !== undefined) {
    expect(look()).toEqual(old);
  }
  // A program that is broken here is so for each file.
  if (readdirSync(bin).length === 0) {
    expect(second).toBe("written");
  }
  const left = readdirSync(folder, { recursive: true }).map(String);
  expect(left.filter((one) => one.includes(".suco-copy."))).toEqual([]);
});

test("a copy also works with a mv that has no -T", () => {
  const { at, bin, copy } = setup();
  program(
    join(bin, "mv"),
    `for one in "$@"; do case $one in --help | -T) exit 1;; esac; done; ${real("mv")}`,
  );
  expect(copy("file")).toBe("written");
  expect(read(at("file"))).toBe("new\n");
});

test("a script that did not arrive as a whole does nothing", () => {
  const { folder, run, prepared } = setup();
  const contents = base64("0123456789".repeat(100));
  const script = copyScript(
    [prepared("one", { contents }), prepared("two", { contents })],
    true,
  );
  const start = script.indexOf("<<'END_OF_FILE'");
  for (let end = start; end < script.lastIndexOf("}"); end += 97) {
    expect(run(script.slice(0, end))).toEqual([]);
  }
  expect(readdirSync(folder)).toEqual([]);
  expect(run(script)).toEqual(["written", "written"]);
}, 60_000);

const withServer = (
  name: string,
  body: (s: SshServer) => void | Promise<void>,
) =>
  test.skipIf(SSHD === null)(
    name,
    () => {
      if (server === undefined) {
        throw new Error("There is no SSH server");
      }
      return body(server);
    },
    60_000,
  );
const trusted = (s: SshServer) => ({
  hostKeys: [read(`${s.folder}/host.pub`).split(" ").slice(0, 2).join(" ")],
});
/** Use another program for `ssh` during `body`. */
const withSsh = async (
  s: SshServer,
  text: string,
  body: () => void | Promise<void>,
) => {
  const path = join(s.folder, "bin", "ssh");
  const original = read(path);
  program(path, text);
  try {
    await body();
  } finally {
    writeFileSync(path, original);
  }
};
const files = (s: SshServer, ...names: ReadonlyArray<string>) =>
  names.map((name) => {
    const source = join(s.folder, `source of ${name}`);
    writeFileSync(source, `${name}\n`, { mode: 0o600 });
    return { source, destination: join(s.folder, name) };
  });

withServer(
  "copy-to-hosts copies files, and separates a host that is down",
  (s) => {
    const [one, two] = files(s, "copied", "far");
    const input = {
      hosts: [
        s.here("web", trusted(s)),
        s.here("down", { ...trusted(s), port: 1 }),
      ],
      files: [one, two],
    };
    expect(s.run("copy-to-hosts", input)).toEqual({
      hosts: [
        {
          name: "web",
          files: [
            { destination: one?.destination, status: "written" },
            // The server of these tests has this file.
            { destination: two?.destination, status: "kept" },
          ],
        },
      ],
      failed: [
        {
          name: "down",
          reason: expect.stringContaining("not reached: "),
          problem: "not reached",
        },
      ],
    });
    expect(read(one?.destination ?? "")).toBe("copied\n");
    expect(modeOf(one?.destination ?? "")).toBe("600");
  },
);

withServer("copy-to-hosts can use sudo", async (s) => {
  const log = join(s.folder, "sudo.log");
  program(
    join(s.folder, "bin", "sudo"),
    `echo "$*" >>'${log}'\n[ "$1" = -n ] && shift\nexec "$@"`,
  );
  await withSsh(
    s,
    `while [ "$1" != -- ]; do shift; done\nexec sh -c "$3"`,
    async () => {
      expect(
        await s.runHere(
          "copy-to-hosts",
          {
            hosts: [s.here("web")],
            files: files(s, "by root"),
            sudo: true,
          },
          1,
        ),
      ).toMatchObject({ hosts: [{ files: [{ status: "written" }] }] });
    },
  );
  expect(read(log)).toStartWith("-n sh ");
});

withServer(
  "copy-to-hosts does not guess about a file if the answer is not whole",
  async (s) => {
    const input = { hosts: [s.here("web")], files: files(s, "a", "b") };
    const written = String.raw`printf 'suco-started\n{"status":"written","reason":""}\n'`;
    await withSsh(s, `${written}; echo closed >&2; exit 255`, async () => {
      expect(await s.runHere("copy-to-hosts", input, 1)).toEqual({
        hosts: [],
        failed: [
          {
            name: "web",
            reason: "connection lost: closed",
            problem: "connection lost",
          },
        ],
      });
    });
    await withSsh(s, written, async () => {
      expect(await s.runHere("copy-to-hosts", input, 1)).toMatchObject({
        hosts: [
          {
            files: [
              { status: "written" },
              {
                status: "failed",
                reason: expect.stringContaining("no result"),
              },
            ],
          },
        ],
      });
    });
  },
);

withServer("copy-to-hosts checks the files before it connects", async (s) => {
  const [one = { source: "", destination: "" }] = files(s, "never");
  const big = (name: string, mode: number) => {
    const source = join(s.folder, name);
    writeFileSync(source, Buffer.alloc(3 * 1024 * 1024), { mode });
    return { source, destination: one.destination };
  };
  await withSsh(s, `touch '${s.folder}/connected'; exit 255`, async () => {
    for (const [given, reason] of [
      [Array.from({ length: 21 }, () => one), "files"],
      // Nobody can read the second, so it looks at the size first.
      [[big("big one", 0o600), big("big two", 0o000)], "5 MB"],
      [[{ ...one, source: s.folder }], "not a normal file"],
      [[{ ...one, source: join(s.folder, "none") }], "none"],
      [[{ ...one, mode: "0999" }], "mode"],
      ...["/a\nb", "/a\0b", "/", "/folder/", "relative/file"].map(
        (destination) => [[{ ...one, destination }], "destination"] as const,
      ),
    ] as const) {
      const output = await s.runHere(
        "copy-to-hosts",
        { hosts: [s.here("web")], files: given },
        1,
      );
      expect(output).toMatchObject({
        _tag: expect.stringMatching(/^(?:AbilityFailed|InvalidAbilityInput)$/u),
      });
      expect(JSON.stringify(output)).toContain(reason);
    }
  });
  expect(readdirSync(s.folder)).not.toContain("connected");
});

withServer(
  "wait-for-host waits for another boot id, and says what is wrong",
  async (s) => {
    const host = s.here("web", trusted(s));
    const wait = (more: Record<string, unknown>) =>
      s.runHere("wait-for-host", { host, ...more }, 10);
    const { bootId, ...first } = decodeWait(
      s.run("wait-for-host", { host, timeoutSeconds: 10 }),
    );
    expect(first).toEqual({ name: "web", ok: true });
    expect(bootId).toMatch(/^\S+$/u);
    expect(await wait({ timeoutSeconds: 10, since: "another" })).toEqual({
      name: "web",
      ok: true,
      bootId,
    });
    expect(await wait({ timeoutSeconds: 3, since: bootId })).toEqual({
      name: "web",
      ok: false,
      bootId,
      problem: "It has not restarted",
    });
    expect(
      await wait({ timeoutSeconds: 3, host: { ...host, port: 1 } }),
    ).toEqual({
      name: "web",
      ok: false,
      bootId: null,
      problem: expect.stringMatching(/not reached: .*refused/u),
    });
  },
);

withServer(
  "wait-for-host tries again after a try that hangs, but ends in time",
  async (s) => {
    const marker = join(s.folder, "second try");
    const first = `[ -e '${marker}' ] || { touch '${marker}'; exec sleep 60; }`;
    const answer = String.raw`printf 'suco-started\nboot-2\n'`;
    await withSsh(s, `${first}\n${answer}`, async () => {
      const input = { host: s.here("web"), since: "boot-1" };
      const started = Date.now();
      expect(
        await s.runHere("wait-for-host", { ...input, timeoutSeconds: 1 }, 10),
      ).toEqual({
        name: "web",
        ok: false,
        bootId: null,
        problem: "No answer yet",
      });
      expect(Date.now() - started).toBeLessThan(5000);
      rmSync(marker);
      expect(
        await s.runHere("wait-for-host", { ...input, timeoutSeconds: 30 }, 10),
      ).toMatchObject({ ok: true, bootId: "boot-2" });
    });
  },
);
