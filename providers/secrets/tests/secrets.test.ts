import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { asProgram, here } from "../../../tests/fixtures/run.ts";

/** It writes down how it was started, prints a secret, and fails for `missing`. */
const PROGRAM = `#!/bin/sh
echo "$(basename "$0") in $PWD: $*" >>"$HOME/log"
case "$*" in *missing*) echo "part-of-a-secret"; echo "there is no such item" >&2; exit 1 ;; esac
case "$0" in *fnox) echo "secret-of-fnox" ;; *) printf 'secret with\\na line\\n' ;; esac
`;
const ABILITIES = {
  // An ability of the user, which measures a secret.
  "measure-secret/contract.ts": `import { Schema } from "effect";
import { Ability, SecretMissing } from "suco";
export class MeasureSecret extends Ability("measure-secret", {
  description: "Measure a secret.",
  effect: "reads",
  input: {},
  output: { length: Schema.Int, text: Schema.String },
  errors: [SecretMissing],
  secrets: { TOKEN: "a token" },
}) {}
`,
  "measure-secret/run.ts": `import { Effect, Redacted } from "effect";
import { MeasureSecret } from "./contract.ts";
export const MeasureSecretImplementation = MeasureSecret.implement(
  Effect.succeed(
    Effect.fn(function* (_, { secrets }) {
      const text = Redacted.value(yield* secrets.TOKEN);
      return { length: text.length, text };
    }),
  ),
);
`,
  // A secret reader of the user.
  "read-pass-secret/contract.ts": `import { SecretReader } from "suco";
export class ReadPassSecret extends SecretReader("read-pass-secret", {
  description: "Read a secret of pass.",
  scheme: "pass",
}) {}
`,
  "read-pass-secret/run.ts": `import { Effect } from "effect";
import { ReadPassSecret } from "./contract.ts";
export const ReadPassSecretImplementation = ReadPassSecret.implement(
  Effect.succeed(({ address }) => Effect.succeed({ secret: address.toUpperCase() })),
);
`,
};

let home = "";
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(home, path)), { recursive: true });
  writeFileSync(join(home, path), text);
};
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "suco-readers-")));
  for (const [path, text] of Object.entries(ABILITIES)) {
    write(join(".agents/abilities", path), text);
  }
  for (const name of ["op", "vals", "fnox"]) {
    write(`bin/${name}`, PROGRAM);
    chmodSync(join(home, "bin", name), 0o700);
  }
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const suco = async (args: ReadonlyArray<string>, env = {}, run = here) => {
  write("log", "");
  const around = {
    folder: home,
    env: { PATH: `${home}/bin:/usr/bin:/bin`, ...env },
  };
  const { stdout, stderr, exitCode } = await run(args, around);
  return {
    output: String(exitCode === 0 ? stdout : stderr),
    log: readFileSync(join(home, "log"), "utf8").trim(),
  };
};
const measure = async (TOKEN: string, env = {}, run = here) => {
  const { output, log } = await suco(
    ["run", "measure-secret"],
    { TOKEN, ...env },
    run,
  );
  const parsed: unknown = JSON.parse(output);
  return { output: parsed, log };
};
const hidden = (length: number) => ({ length, text: "<redacted>" });

test.each([
  [
    "op://vault/an item/field",
    19,
    "op",
    "read --no-newline op://vault/an item/field",
  ],
  [
    "ref+vault://secret/app#/key",
    19,
    "vals",
    "get ref+vault://secret/app#/key",
  ],
])("%s is read with its program", async (address, length, program, args) => {
  // Each byte counts, also a line break at the end.
  expect(await measure(address)).toEqual({
    output: hidden(length),
    log: `${program} in ${home}: ${args}`,
  });
});

test("fnox reads only the file of the user, or the one that the address names", async () => {
  // It can run code. The project here is not one that the user trusts.
  write("fnox.toml", "");
  const length = "secret-of-fnox".length;
  expect(await measure("fnox://TOKEN")).toEqual({
    output: hidden(length),
    log: "fnox in /: get TOKEN",
  });
  expect(await measure(`fnox://${home}/other/fnox.toml#TOKEN`)).toEqual({
    output: hidden(length),
    log: `fnox in /: --config ${home}/other/fnox.toml get TOKEN`,
  });
  for (const wrong of ["fnox://fnox.toml#TOKEN", "fnox://--help", "fnox://"]) {
    expect(await measure(wrong)).toMatchObject({
      output: {
        error: {
          _tag: "SecretMissing",
          reason: expect.stringContaining("write fnox://<name>"),
        },
      },
      log: "",
    });
  }
});

test("a program that fails or is not there says why, and shows no part of a secret", async () => {
  const failure = (reason: string) => ({
    error: { _tag: "SecretMissing", secret: "TOKEN", isSet: true, reason },
  });
  const { output } = await measure("op://vault/missing/field");
  expect(output).toMatchObject(
    failure(
      "TOKEN at op://vault/missing/field cannot be read: there is no such item",
    ),
  );
  expect(JSON.stringify(output)).not.toContain("part-of-a-secret");
  expect(
    (await measure("ref+gcpsecrets://a/b", { PATH: "/nowhere" })).output,
  ).toEqual({
    _tag: "AbilityFailed",
    ability: "measure-secret",
    ...failure(
      "TOKEN at ref+gcpsecrets://a/b cannot be read: vals is not installed. See https://github.com/helmfile/vals",
    ),
  });
});

test("a user can add a reader, and no agent can call one", async () => {
  expect((await measure("pass://email/token")).output).toEqual(hidden(18));
  // A real program also sees the ability of the user and the readers that it hides.
  const { output } = await suco(["list"], {}, asProgram);
  expect(output).toContain('"measure-secret"');
  expect(output).not.toMatch(/read-(?:pass|1password|vals|fnox)-secret/u);
  for (const name of ["read-pass-secret", "read-1password-secret"]) {
    const input = '{"address":"op://vault/item/field"}';
    const { output: refused, log } = await suco([
      "run",
      name,
      "--input",
      input,
    ]);
    expect(refused).toContain("AbilityNotFound");
    expect(log).toBe("");
  }
});
