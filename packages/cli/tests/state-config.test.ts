import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const fixture = () => {
  const home = mkdtempSync(join(tmpdir(), "suco-config-"));
  const root = join(home, "project");
  const cwd = join(root, "sub");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(root, ".git"));
  const run = (args: Array<string>, env: Record<string, string> = {}) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync([MAIN, ...args], {
      cwd,
      env: {
        PATH: process.env["PATH"],
        HOME: home,
        XDG_STATE_HOME: join(home, "state"),
        SUCO_DATA: "memory",
        ...env,
      },
    });
    return { exitCode, out: String(stdout), err: String(stderr) };
  };
  return {
    run,
    home,
    write: (text: string, name = "suco.yaml") =>
      writeFileSync(join(root, name), text),
    [Symbol.dispose]: () => rmSync(home, { recursive: true, force: true }),
  };
};
const inspect = ["state", "watch-hosts"];
test("Postgres approval and precedence never include the connection URL", () => {
  using f = fixture();
  const url = "postgres://reader:private@db.invalid/shop?sslmode=disable";
  f.write("state: postgres\nproject: shop");
  expect(f.run(inspect).err).toContain("suco trust");
  const env = { SUCO_STATE_POSTGRES_URL: url };
  const trust = f.run(["trust"], { CI: "true", ...env });
  expect(trust.out).toContain("postgres");
  expect(trust.out + trust.err).not.toContain("private");
  expect(f.run(inspect, { DATABASE_URL: url }).err).toContain(
    "SUCO_STATE_POSTGRES_URL",
  );
  const bad = f.run([...inspect, "--state", "s3://test"], {
    ...env,
    SUCO_STATE: "postgres",
  });
  expect(bad.err).toContain("Invalid SUCO_STATE_POSTGRES_URL");
  expect(bad.out + bad.err).not.toContain("private");
  f.write(`state: ${url}`);
  const refused = f.run(["trust"], { CI: "true" });
  expect(refused.exitCode).not.toBe(0);
  expect(refused.out + refused.err).not.toContain("private");
}, 15000);
test("D1 requires approval and only accepts credentials from the environment", () => {
  using f = fixture();
  const address =
    "d1://0123456789abcdef0123456789abcdef/12345678-1234-4234-8234-123456789abc";
  f.write(`state: ${address}\nproject: shop`);
  expect(f.run(inspect).err).toContain("suco trust");
  expect(f.run(["trust"], { CI: "true" }).out).toContain(address);
  expect(f.run(inspect).err).toContain("CLOUDFLARE_API_TOKEN");
  expect(
    f.run([...inspect, "--state", "s3://test"], { SUCO_STATE: address }).err,
  ).toContain("CLOUDFLARE_API_TOKEN");
  f.write(`state: ${address}\nCLOUDFLARE_API_TOKEN: private`);
  expect(f.run(inspect).err).toContain("Invalid root");
  const bad = f.run(inspect, { SUCO_STATE: `${address}?token=private` });
  expect(bad.err).toContain("Invalid SUCO_STATE");
  expect(bad.err).not.toContain("private");
}, 15000);
test("Azure trust covers the container and prefix, never credentials", () => {
  using f = fixture();
  const address = "azure://example/team-state/shop";
  f.write(`state: ${address}\nproject: shop`);
  expect(f.run(inspect).err).toContain("suco trust");
  expect(f.run(["trust"], { CI: "true" }).out).toContain(address);
  expect(f.run(inspect).err).toContain("AZURE_STORAGE_SAS_TOKEN");
  f.write(`state: ${address}/other\nproject: shop`);
  expect(f.run(inspect).err).toContain("suco trust");
  f.write(`state: ${address}?sig=private`);
  const refused = f.run(["trust"], { CI: "true" });
  expect(refused.exitCode).not.toBe(0);
  expect(refused.out + refused.err).not.toContain("private");
});
test("only the approved destination is usable, even from below the project root", () => {
  using f = fixture();
  f.write("state: s3://test/one\nproject: shop");
  expect(f.run(inspect).err).toContain("suco trust");
  expect(f.run(["trust"], { CI: "true", AI_AGENT: "1" }).exitCode).not.toBe(0);
  const trusted = f.run(["trust"], { CI: "true" });
  expect(trusted.out).toContain("s3://test/one");
  expect(trusted.out).toContain("shop");
  expect(f.run(inspect).err).toContain("AWS_ACCESS_KEY_ID");
  f.write("state: s3://test/one\nproject: another");
  expect(f.run(inspect).err).toContain("suco trust");
  expect(f.run([...inspect, "--project-name", "explicit"]).err).toContain(
    "AWS_ACCESS_KEY_ID",
  );
  f.write("state: s3://test/two\nproject: shop");
  expect(f.run(inspect).err).toContain("suco trust");
}, 15000);
test("per-key overrides warn and do not authorize the other key", () => {
  using f = fixture();
  f.write('{"project":"shop"}', "suco.json");
  const args = [...inspect, "--state", "s3://flag"];
  expect(f.run(args).err).toContain("suco trust");
  const result = f.run([...args, "--project-name", "flag"], {
    SUCO_STATE: "s3://env",
    SUCO_PROJECT: "env",
  });
  expect(result.err).toContain("SUCO_STATE overrides --state");
  expect(result.err).toContain("SUCO_PROJECT overrides --project-name");
  expect(result.err).toContain("s3://env needs AWS_ACCESS_KEY_ID");
});
test("strict project files reject secrets, unknown fields and ambiguous inputs", () => {
  using f = fixture();
  expect(f.run(inspect).out).toContain('"destination": "memory"');
  for (const text of ["state: s3://user:private@host/path", "other: private"]) {
    f.write(text);
    const result = f.run(inspect);
    expect(result.exitCode).not.toBe(0);
    expect(result.err).toContain("suco.yaml");
    expect(result.err).not.toContain("private");
  }
  f.write("{}", "suco.json");
  expect(f.run(inspect).err).toContain("both");
});

test("explicit winners and catalogue commands ignore malformed project storage", () => {
  using f = fixture();
  f.write("state: [");
  expect(
    f.run([...inspect, "--project-name", "shop"], { SUCO_STATE: "s3://test" })
      .err,
  ).toContain("AWS_ACCESS_KEY_ID");
  for (const cmd of ["list", "show"]) {
    expect(
      f.run([cmd, "watch-hosts"], { SUCO_STATE: "invalid" }).exitCode,
    ).toBe(0);
  }
});
test("never print unknown keys or invalid values", () => {
  using f = fixture();
  const secret = "s3://user:private@bucket";
  for (const result of [
    f.run(inspect, { SUCO_STATE: secret }),
    f.run([...inspect, "--state", secret]),
    f.run([...inspect, "--state", "s3://test", "--project-name", secret]),
    f.run(inspect, { SUCO_STATE: "s3://test", SUCO_PROJECT: secret }),
  ]) {
    expect(result.exitCode).not.toBe(0);
    expect(result.err + result.out).not.toContain("private");
    expect(result.err).toContain("environment");
  }
  const token = "token_like_0123456789";
  f.write(`${token}: private`);
  for (const args of [[...inspect, "--state", "s3://test"], ["trust"]]) {
    const result = f.run(args);
    expect(result.exitCode).not.toBe(0);
    expect(result.err + result.out).not.toContain(token);
    expect(result.err + result.out).not.toContain("private");
    expect(result.err).toContain("suco.yaml");
    expect(result.err).toContain("state or project");
  }
});
test("before approval a workflow can return a result but cannot retain it", () => {
  using f = fixture();
  f.write("state: s3://test\nproject: shop");
  const dir = join(f.home, ".agents/abilities/local-example");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "workflow.yaml"),
    `description: Return a constant.
keepResults: 2
input: {}
steps:
  - id: choice
    match: true
    cases:
      - matches: true
        output: ok
    else: { output: no }
output: { answer: { $from: choice } }
`,
  );
  const result = f.run(["run", "local-example"]);
  expect(result.err).toContain("suco trust");
  expect(result.err).toContain("not kept");
  expect(result.exitCode).toBe(0);
  expect(result.out).toContain("ok");
});

test.each([
  ["--state", "s3://test", "state: s3://user:private@bucket\nproject: shop"],
  ["--project-name", "shop", "state: s3://test\nproject: private?"],
])("%s replaces only its field, trust validates both", (flag, value, text) => {
  using f = fixture();
  const args = [...inspect, flag, value];
  f.write(text);
  const blocked = f.run(args);
  expect(blocked.err).toContain("suco trust");
  expect(blocked.err).not.toContain("private");
  const refused = f.run(["trust"], { CI: "true" });
  expect(refused.exitCode).not.toBe(0);
  expect(refused.err + refused.out).not.toContain("private");
  f.write("state: s3://test\nproject: shop");
  expect(f.run(["trust"], { CI: "true" }).exitCode).toBe(0);
  f.write(text);
  expect(f.run(args).err).toContain("AWS_ACCESS_KEY_ID");
});

test("a project-only file needs a valid name for bucket access and trust, not local state", () => {
  using f = fixture();
  f.write("project: '?'");
  const local = f.run(inspect);
  expect(local.exitCode).toBe(0);
  expect(local.out).toContain('"destination": "memory"');
  for (const result of [
    f.run(inspect, { SUCO_STATE: "s3://test" }),
    f.run(["trust"], { CI: "true" }),
  ]) {
    expect(result.exitCode).not.toBe(0);
    expect(result.err).toContain("Invalid suco.yaml");
  }
  f.write("state: s3://test\nproject: '?'");
  expect(f.run(inspect).err).toContain("Invalid suco.yaml");
});
