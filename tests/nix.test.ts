import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { addFor } from "./fixtures/add.ts";

// Each test starts Suco some times, and a busy computer needs more than the usual 5 seconds for that.
setDefaultTimeout(60_000);

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);

/**
 * It runs the script here. The computer with the name `web` has its files in the folder `web`, so
 * each path in the script leads there.
 */
const SSH = `#!/bin/sh
while [ "$1" != -- ]; do shift; done
[ -d "$FAKES/$2" ] || { echo "No route to host" >&2; exit 255; }
export ROOT="$FAKES/$2" PATH="$FAKES/$2/bin:$PATH"
shift 2
sed "s|/nix/var/|$ROOT&|g; s|/nix/store/|$ROOT&|g; s|/run/|$ROOT&|g" >"$ROOT/script"
sh -c "$*" <"$ROOT/script" >"$ROOT/out" 2>"$ROOT/err"
code=$?
sed "s|$ROOT||g" "$ROOT/out"
sed "s|$ROOT||g" "$ROOT/err" >&2
exit $code
`;

/** The programs of the computer. Each writes in `log` how it was called. */
const log = (name: string) =>
  `#!/bin/sh\necho "${name} $*" | sed "s|$ROOT||g" >>"$ROOT/log"\n`;
const PROGRAMS = {
  sudo: `${log("sudo")}shift\nexec "$@"\n`,
  systemctl: `#!/bin/sh
[ "$*" = "list-units --state=failed,auto-restart --plain --no-legend --full --no-pager" ] || exit 9
[ ! -e "$ROOT/no-bus" ] || { echo "Failed to connect to bus" >&2; exit 1; }
cat "$ROOT/failed" 2>/dev/null || true
`,
  "nixos-rebuild": `${log("nixos-rebuild")}
case $* in
*broken*)
  # What an earlier build left must not count.
  ln -s "$ROOT"/nix/store/*-26.11 result
  cat >&2 <<'END'
warning: Git tree '/etc/nixos' is dirty
building '/nix/store/mhc1z5h3qrlk0kv370gzawqjl8dfgcw0-bad.drv'...
error: Cannot build '/nix/store/mhc1z5h3qrlk0kv370gzawqjl8dfgcw0-bad.drv'.
       Reason: builder failed with exit code 3.
       Last 200 log lines:
END
  for line in $(seq 200); do echo "       > line $line of the log" >&2; done
  echo "       > main.c:3: error: no such thing" >&2
  # Then each build that needs it, up to the system.
  for name in $(seq 40); do cat >&2 <<END
error: Cannot build '/nix/store/wp9l7i829wwa3q0gwjps4jawfqij9ncb-part-$name.drv'.
       Reason: 1 dependency failed.
       Output paths:
         /nix/store/d7f9fy3ryqaa9synir9dkhk1npv7rmn7-part-$name
END
  done
  echo "error: 1 dependencies of derivation '/nix/store/a-system.drv' failed to build" >&2
  exit 1 ;;
*nothing*) exit 0 ;;
esac
pwd >"$ROOT/built-in"
ln -s "$ROOT"/nix/store/*-26.11 result
`,
  /** The first lines are from the manual of `nix store diff-closures`, the last from Nix 2.36. */
  nix: `${log("nix")}
case $* in *" result") echo "error: cannot find flake 'flake:result' in the flake registries" >&2; exit 1 ;; esac
printf 'acpi-call: 2020-04-07-5.8.16 → 2020-04-07-5.8.18\\n'
printf 'bluez-qt: +12.6 KiB\\n'
printf 'dolphin: 20.08.1 → 20.08.2, \\033[31;1m+13.9 KiB\\033[0m\\n'
printf 'kdeconnect: 20.08.2 → ∅, -6597.8 KiB\\n'
printf 'libfoo: 1.2, 1.3 → 1.4\\n'
printf 'deploy: ∅ → ε\\n'
printf 'glibc: 2.40-224 → 2.44-94, 5.1 MiB\\n'
`,
};

const FOUND = {
  nixpkgs: "26.11.20261223.a70507a",
  packages: [
    {
      attribute: "jq",
      version: "1.8.2",
      description: "Lightweight and flexible command-line JSON processor",
      program: "jq",
      refused: [],
    },
  ],
  more: false,
};
const UNREADABLE = {
  attribute: "unreadable",
  version: null,
  description: null,
  program: null,
  refused: null,
};
/** The `nix` of this computer. */
const NIX = `#!${process.execPath}
import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
writeFileSync(process.env.FAKES + "/args", JSON.stringify(args));
if (args.includes("github:NixOS/nixpkgs/nixos-1.0#pkgs")) {
  console.error("evaluation warning: old\\nerror: unable to download 'https://api.github.com/'");
  process.exit(1);
}
// It finds nothing with the first word, and cannot evaluate what it finds with the second.
const found = args.at(-1).includes('"library"')
  ? { packages: [] }
  : args.at(-1).includes('"unreadable"')
    ? { packages: [${JSON.stringify(UNREADABLE)}] }
    : {};
console.log(JSON.stringify({ ...${JSON.stringify(FOUND)}, ...found }));
`;

const pathOf = (version: string) =>
  `/nix/store/${version.replaceAll(".", "").padEnd(32, "0")}-nixos-system-web-${version}`;
const OLD = { path: pathOf("25.11"), version: "25.11.1 (Xantusia)" };
const NEW = { path: pathOf("26.11"), version: "26.11.2 (Zebra)" };

let folder = "";
const web = (path: string) => join(folder, "web", path);
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
};
const link = (name: string, target: string) => {
  mkdirSync(dirname(web(name)), { recursive: true });
  rmSync(web(name), { force: true });
  symlinkSync(target, web(name));
};
const logged = () => readFileSync(web("log"), "utf8");

const makeSystem = (
  { path, version }: typeof OLD,
  kernel: string,
  units: Readonly<Record<string, string>>,
) => {
  write(web(join(path, "nixos-version")), version);
  write(
    web(join(path, "sw/bin/nixos-version")),
    `#!/bin/sh\n[ "$1" = --configuration-revision ] && echo abc123\n`,
  );
  for (const [name, text] of Object.entries(units)) {
    const file = join(path, "etc/systemd/system", name);
    // As NixOS does it, a unit that starts with another is a link.
    if (text.startsWith("../")) {
      link(file, text);
    } else {
      write(web(file), text);
    }
  }
  for (const part of ["initrd", "kernel", "kernel-modules"]) {
    write(web(`nix/store/${kernel}/${part}`), "");
    link(join(path, part), web(`nix/store/${kernel}/${part}`));
  }
  write(web(join(path, "kernel-params")), "loglevel=4");
};

const suco = (args: ReadonlyArray<string>, stdin = "") => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [process.execPath, MAIN, ...args],
    {
      cwd: folder,
      env: {
        PATH: `${folder}:${process.env["PATH"] ?? ""}`,
        HOME: folder,
        FAKES: folder,
        SUCO_DATA: "memory",
      },
      stdin: new TextEncoder().encode(stdin),
    },
  );
  return String(exitCode === 0 ? stdout : stderr);
};
const run = (ability: string, input: Readonly<Record<string, unknown>>) => {
  const output: unknown = JSON.parse(
    suco(["run", ability, "--input", "-"], JSON.stringify(input)),
  );
  return output;
};
const host = { name: "web", address: "web" };
const failure = (reason: string) => ({
  error: { _tag: "NixFailed", reason: expect.stringContaining(reason) },
});
const failedHost = (reason: string) => ({
  hosts: [],
  failed: [{ name: "web", reason: expect.stringContaining(reason) }],
});

beforeAll(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "suco-nix-")));
  addFor(folder, "nix");
  write(join(folder, "ssh"), SSH);
  write(join(folder, "nix"), NIX);
});
beforeEach(() => {
  rmSync(web(""), { recursive: true, force: true });
  for (const [name, text] of Object.entries(PROGRAMS)) {
    write(web(`bin/${name}`), text);
  }
  makeSystem(OLD, "linux-6.12", {
    "old.service": "1",
    "same.service": "1",
    "shop.service": "1",
    "shop.service.d/overrides.conf": "1",
    "multi-user.target.wants/shop.service": "../shop.service",
    "timers.target.wants/shop.timer": "../shop.timer",
  });
  makeSystem(NEW, "linux-6.18", {
    "new.service": "1",
    "same.service": "1",
    "shop.service": "2",
    "shop.service.d/overrides.conf": "2",
    "multi-user.target.wants/shop.service": "../shop.service",
    "timers.target.wants/new.timer": "../new.timer",
  });
  for (const [name, target] of [
    ["run/current-system", web(OLD.path)],
    ["run/booted-system", web(OLD.path)],
    ["nix/var/nix/profiles/system-9-link", web(NEW.path)],
    ["nix/var/nix/profiles/system-10-link", web(OLD.path)],
    ["nix/var/nix/profiles/system-8-link", web("nix/store/gone")],
    ["nix/var/nix/profiles/system", "system-10-link"],
  ] as const) {
    link(name, target);
  }
  write(web("log"), "");
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

test("find-nix-packages asks Nix, and changes and builds nothing", () => {
  expect(run("find-nix-packages", { words: ["JSON", "processor"] })).toEqual(
    FOUND,
  );
  const args = readFileSync(join(folder, "args"), "utf8");
  for (const part of [
    '"--extra-experimental-features","nix-command flakes"',
    '"--no-accept-flake-config"',
    '"--no-allow-import-from-derivation"',
    '"--no-write-lock-file"',
    '"nixpkgs#pkgs"',
    String.raw`words = [ \"json\" \"processor\" ];`,
  ]) {
    expect(args).toContain(part);
  }

  const input = { words: ["requests"], set: "python3Packages" };
  for (const nixpkgs of ["nixos-26.11", "release-26.11", "master"]) {
    expect(run("find-nix-packages", { ...input, nixpkgs })).toEqual(FOUND);
    const more = readFileSync(join(folder, "args"), "utf8");
    expect(more).toContain(`"github:NixOS/nixpkgs/${nixpkgs}#pkgs"`);
    expect(more).toContain(String.raw`\"python3Packages\"`);
  }

  expect(run("find-nix-packages", { ...input, nixpkgs: "nixos-1.0" })).toEqual({
    _tag: "AbilityFailed",
    ability: "find-nix-packages",
    error: {
      _tag: "NixFailed",
      reason: "error: unable to download 'https://api.github.com/'",
    },
  });
});

test("find-nix-packages does not say that a set has no such package", () => {
  const words = ["http", "library"];
  expect(
    run("find-nix-packages", { words, set: "python3Packages" }),
  ).toMatchObject(failure("did not read the descriptions there"));
  // It has looked at the descriptions of the main packages.
  expect(run("find-nix-packages", { words })).toMatchObject({ packages: [] });
});

test("find-nix-packages gives null for what Nix could not evaluate", () => {
  expect(run("find-nix-packages", { words: ["unreadable"] })).toMatchObject({
    packages: [UNREADABLE],
  });
  expect(suco(["show", "find-nix-packages"])).toContain(
    "Null is what Nix could not evaluate",
  );
});

test("find-nix-packages says that its list can miss a package", () => {
  expect(suco(["show", "find-nix-packages"])).toContain(
    "missing here if the words are only in its description",
  );
});

test("find-nix-packages says it shortly if there is no nix", () => {
  const nix = join(folder, "nix");
  write(nix, "#!/bin/sh\nkill -9 $$\n");
  const { length } = JSON.stringify(run("find-nix-packages", { words: ["a"] }));
  write(nix, "#!/does/not/exist\n");
  expect(run("find-nix-packages", { words: ["a"] })).toMatchObject(
    failure("Get it at https://nixos.org/download"),
  );
  write(nix, NIX);
  // The error of the program has the whole function in the Nix language.
  expect(length).toBeLessThan(300);
});

test("find-nix-packages takes no text that Nix would run, and no other source", () => {
  const words = ["a"];
  for (const input of [
    { words: [] },
    { words: ['"; abort "x'] },
    { words: ["$" + "{builtins.currentTime}"] },
    { words: ["a".repeat(51)] },
    { words: Array.from({ length: 11 }, () => "a") },
    { words, set: 'a" (abort "x") "' },
    { words, set: "a".repeat(101) },
    { words, nixpkgs: "--accept-flake-config" },
    { words, nixpkgs: "nixos-26.11#hello" },
    { words, nixpkgs: "github:somebody/nixpkgs" },
    // GitHub also has the commits of all forks there.
    { words, nixpkgs: "a70507a5bf7d".padEnd(40, "0") },
    { words, nixpkgs: "a70507a5bf7d" },
    { words, nixpkgs: "pull/1/head" },
    { words, nixpkgs: "nixos-26.11/../a70507a5bf7d" },
    { words, nixpkgs: "/home/me/nixpkgs" },
  ]) {
    expect(run("find-nix-packages", input)).toMatchObject({
      _tag: "InvalidAbilityInput",
    });
  }
});

test("read-nixos-systems gives the state of each computer and its generations", () => {
  write(
    web("failed"),
    "shop.service loaded failed failed The shop\ndev-disk-by\\x2dlabel-a.swap loaded failed failed Swap\n",
  );
  const off = { name: "off", address: "off" };
  const time = expect.stringMatching(/^\d{4}-\d\d-\d\dT/u);
  const state = {
    name: "web",
    running: OLD,
    revision: "abc123",
    profile: OLD,
    needsRestart: false,
    failedUnits: ["shop.service", String.raw`dev-disk-by\x2dlabel-a.swap`],
    generations: [
      { number: 10, time, ...OLD },
      { number: 9, time, ...NEW },
    ],
  };
  expect(run("read-nixos-systems", { hosts: [host, off] })).toEqual({
    hosts: [state],
    failed: [
      {
        name: "off",
        reason: "not reached: No route to host",
        problem: "not reached",
      },
    ],
  });

  const read = () => run("read-nixos-systems", { hosts: [host] });
  link("nix/var/nix/profiles/system", "system-9-link");
  expect(read()).toMatchObject({
    hosts: [{ running: OLD, profile: NEW, needsRestart: true }],
  });
  // Without one of the parts, nobody knows, also if only its link is left.
  for (const part of ["nix/store/linux-6.18/initrd", "kernel-params"]) {
    const file = web(part.includes("/") ? part : join(NEW.path, part));
    rmSync(file);
    expect(read()).toMatchObject({ hosts: [{ needsRestart: null }] });
    write(file, "loglevel=4");
  }
  link("nix/var/nix/profiles/system", "system-10-link");
  expect(read()).toMatchObject({ hosts: [{ needsRestart: false }] });
  // This is how `nixos-version` ends if the configuration does not say its commit.
  write(web(join(OLD.path, "sw/bin/nixos-version")), "#!/bin/sh\nexit 1\n");
  expect(read()).toMatchObject({ hosts: [{ running: OLD, revision: null }] });
  // Another system with the same kernel can start it with other parameters.
  for (const [params, needsRestart] of [
    ["loglevel=4", false],
    ["loglevel=7", true],
  ] as const) {
    const other = { path: pathOf("25.12"), version: "25.12" };
    makeSystem(other, "linux-6.12", {});
    write(web(join(other.path, "kernel-params")), params);
    link("nix/var/nix/profiles/system", web(other.path));
    expect(read()).toMatchObject({ hosts: [{ profile: other, needsRestart }] });
  }
  rmSync(web("run/booted-system"));
  expect(read()).toMatchObject({ hosts: [{ needsRestart: null }] });
});

test("a computer that cannot give an answer is not one without a problem", () => {
  const read = () => run("read-nixos-systems", { hosts: [host] });
  write(web("failed"), "0 loaded units listed.\n");
  expect(read()).toMatchObject(failedHost("failedUnits"));
  write(web("no-bus"), "");
  expect(read()).toMatchObject(failedHost("Failed to connect to bus"));
  rmSync(web("nix/var/nix/profiles/system"));
  expect(read()).toMatchObject(failedHost("profiles/system: No such file"));
  write(web("elsewhere/nixos-version"), "1");
  link("nix/var/nix/profiles/system", web("elsewhere"));
  rmSync(web("no-bus"));
  rmSync(web("failed"));
  expect(read()).toMatchObject(failedHost('at ["profile"]["path"]'));
  rmSync(web("run/current-system"));
  expect(read()).toMatchObject(failedHost("This computer does not run NixOS"));
});

test.skipIf(existsSync("/run/current-system"))(
  "read-nixos-systems asks this computer without hosts",
  () => {
    const reason = "This computer does not run NixOS";
    expect(run("read-nixos-systems", {})).toEqual({
      hosts: [],
      failed: [{ name: "this computer", reason }],
    });
  },
);

test("compare-nixos-system builds, says what is different, and activates nothing", () => {
  const flake = "github:me/config?dir=nixos&ref=main#web";
  const { hosts } = Schema.decodeUnknownSync(
    Schema.Struct({ hosts: Schema.Array(Schema.Unknown) }),
  )(run("compare-nixos-system", { hosts: [host], flake }));
  expect(hosts[0]).toEqual({
    name: "web",
    built: NEW,
    running: OLD,
    needsRestart: true,
    packages: [
      {
        name: "acpi-call",
        from: "2020-04-07-5.8.16",
        to: "2020-04-07-5.8.18",
      },
      { name: "dolphin", from: "20.08.1", to: "20.08.2" },
      { name: "kdeconnect", from: "20.08.2", to: "∅" },
      { name: "libfoo", from: "1.2, 1.3", to: "1.4" },
      { name: "deploy", from: "∅", to: "ε" },
      { name: "glibc", from: "2.40-224", to: "2.44-94" },
    ],
    units: {
      added: ["new.service"],
      changed: ["shop.service", "shop.service.d", "timers.target.wants"],
      removed: ["old.service"],
    },
  });
  expect(logged().trim().split("\n")).toEqual([
    `nixos-rebuild build --no-write-lock-file --option accept-flake-config false --flake ${flake}`,
    "nix --extra-experimental-features nix-command flakes store diff-closures /run/current-system ./result",
  ]);
  // Its link is not in a folder of the user, and does not stay.
  expect(existsSync(readFileSync(web("built-in"), "utf8").trim())).toBe(false);

  // It never builds as root.
  run("compare-nixos-system", { hosts: [host], sudo: true });
  expect(run("compare-nixos-system", { hosts: [host] })).toMatchObject({
    hosts: [{ built: NEW }],
  });
  expect(logged()).toContain("accept-flake-config false\n");
  expect(logged()).not.toContain("sudo");
});

test("compare-nixos-system knows where the links of units lead", () => {
  const units = "etc/systemd/system";
  for (const [name, before, after] of [
    ["gone.service", "nowhere", "nowhere"],
    ["lost.service", "same.service", "nowhere"],
    ["found.service", "nowhere", "same.service"],
    // `same.service` and `twin.service` have the same text.
    ["same-alias.service", "same.service", "same.service"],
    ["other-alias.service", "same.service", "twin.service"],
    // It was an alias, and is a unit of its own now.
    ["own.service", "same.service", "../elsewhere/same.service"],
    ["own-too.service", "./same.service", "../elsewhere/same.service"],
    ["still-alias.service", "./same.service", "same.service"],
  ] as const) {
    link(join(OLD.path, units, name), before);
    link(join(NEW.path, units, name), after);
  }
  for (const { path } of [OLD, NEW]) {
    write(web(join(path, units, "twin.service")), "1");
  }
  write(web(join(NEW.path, "etc/systemd/elsewhere/same.service")), "1");
  // The name stays the same, and only one of them has the file.
  for (const [name, has, hasNot] of [
    ["now-gone.service", OLD, NEW],
    ["was-gone.service", NEW, OLD],
  ] as const) {
    write(web(join(has.path, units, name)), "1");
    link(join(hasNot.path, units, name), `gone/${name}`);
  }
  expect(run("compare-nixos-system", { hosts: [host] })).toMatchObject({
    hosts: [
      {
        units: {
          added: ["new.service"],
          changed: [
            "found.service",
            "lost.service",
            "now-gone.service",
            "other-alias.service",
            "own-too.service",
            "own.service",
            "shop.service",
            "shop.service.d",
            "timers.target.wants",
            "was-gone.service",
          ],
          removed: ["old.service"],
        },
      },
    ],
  });
});

test("compare-nixos-system does not hide what it cannot compare", () => {
  const compare = (more = {}) =>
    run("compare-nixos-system", { hosts: [host], ...more });
  rmSync(web("run/booted-system"));
  expect(compare()).toMatchObject({
    hosts: [{ built: NEW, needsRestart: null }],
  });
  expect(compare({ flake: "/nothing" })).toMatchObject(
    failedHost("result: No such file"),
  );
  // A link that leads to nothing has no content to compare.
  const file = "etc/systemd/system/same.service.d/gone.conf";
  write(web(join(OLD.path, file)), "1");
  link(join(NEW.path, file), "nowhere");
  expect(compare()).toMatchObject(failedHost("gone.conf: No such file"));
  write(web(join(NEW.path, file)).replace("gone", "same"), "1");
  rmSync(web(join(OLD.path, file)));
  write(web("bin/nix"), "#!/bin/sh\necho 'error: no space' >&2\nexit 1\n");
  expect(compare()).toMatchObject(failedHost("error: no space"));
  write(web("bin/nix"), "#!/bin/sh\necho 'jq from 1.8.1 to 1.8.2'\n");
  expect(compare()).toMatchObject(failedHost("packages"));
});

test("compare-nixos-system stops at each program that fails", () => {
  for (const { path } of [OLD, NEW]) {
    link(join(path, "etc/systemd/system/alias.service"), "same.service");
  }
  for (const [program, when] of [
    ["sort", "-u"],
    ["ls", "*/system"],
    ["sed", "s/^/package*"],
    ["readlink", "-m*"],
    // Without an option, it says where an alias leads.
    ["readlink", "/*"],
    ["diff", "*"],
  ] as const) {
    write(
      web(`bin/${program}`),
      `#!/bin/sh
case $* in ${when}) echo "${program} ${when} failed" >&2; exit 2 ;; esac
exec ${Bun.which(program) ?? ""} "$@"
`,
    );
    expect(run("compare-nixos-system", { hosts: [host] })).toMatchObject(
      failedHost(`${program} ${when} failed`),
    );
    rmSync(web(`bin/${program}`));
  }
});

test("compare-nixos-system gives only the end of the error that is the reason", () => {
  const input = { hosts: [host], flake: "/etc/nixos#broken" };
  const { failed } = Schema.decodeUnknownSync(
    Schema.Struct({
      failed: Schema.Tuple([Schema.Struct({ reason: Schema.String })]),
    }),
  )(run("compare-nixos-system", input));
  const [{ reason }] = failed;
  expect(reason).toEndWith(
    "> line 200 of the log\n       > main.c:3: error: no such thing",
  );
  expect(reason.length).toBeLessThanOrEqual(2000);
});

test("compare-nixos-system takes no address with a key, and no text for the shell", () => {
  for (const flake of [
    ".",
    "x'; reboot '",
    "--impure",
    "git+https://me:secret@example.com/config",
    "git+https://secret@example.com/config",
    "git+https://example.com/config?access_token=secret",
    "git+https://example.com/config?ref=main&private_token=secret",
    "git+https://example.com/config#web?token=secret",
    `/${"a".repeat(500)}`,
  ]) {
    expect(run("compare-nixos-system", { hosts: [host], flake })).toMatchObject(
      {
        _tag: "InvalidAbilityInput",
      },
    );
  }
  expect(logged()).toBe("");
});
