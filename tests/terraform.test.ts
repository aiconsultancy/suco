import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addFor } from "./fixtures/add.ts";
import { asProgram, runAbility } from "./fixtures/run.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const PREVIEW = "preview-terraform-changes";
const STATE = "read-terraform-state";
const home = mkdtempSync(join(tmpdir(), "suco-terraform-"));
const bin = join(home, "bin");
const answers = join(home, "answers");
const temporary = join(home, "tmp");
const shop = join(home, "shop");
const env = {
  PATH: `${bin}:/usr/bin:/bin`,
  TMPDIR: temporary,
  ANSWERS: answers,
};

/** What Terraform 1.17.3 and OpenTofu 1.13.13 do with these arguments. The files say what they answer. */
const PROGRAM = `#!/bin/sh
echo "$(basename "$0") $*" >>"$ANSWERS/log"
[ -n "$TF_LOG_PATH" ] || echo "[TRACE] as with TF_LOG" >&2
case "$1" in
workspace) echo production ;;
plan)
  for one; do case $one in -out=*) out=\${one#-out=} ;; esac; done
  cp "$ANSWERS/plan" "$out"
  ls -ld "$(dirname "$out")" | cut -c1-10 >>"$ANSWERS/log"
  if [ -e "$ANSWERS/slow" ]; then
    trap 'echo stopped >>"$ANSWERS/log"; exit 1' TERM
    echo "waits" >>"$ANSWERS/log"
    i=0; while [ $i -lt 20 ]; do sleep 0.1; i=$((i + 1)); done
    echo '{"type":"change_summary"}'
    echo "released" >>"$ANSWERS/log"
  fi
  cat "$ANSWERS/lines"
  cat "$ANSWERS/errors" >&2
  exit "$(cat "$ANSWERS/code")" ;;
show) for last; do :; done
  case "$*" in
  *" -json") cat "$ANSWERS/state" ;;
  *" -json "*) cat "$last" ;;
  *) [ -e "$last" ] && cat "$ANSWERS/text" ;;
  esac ;;
output) cat "$ANSWERS/outputs" ;;
state) cat "$ANSWERS/one" 2>/dev/null || { echo "No instance found for the given address!" >&2; exit 1; } ;;
esac
`;
beforeAll(() => {
  for (const folder of [bin, answers, temporary, shop]) {
    mkdirSync(folder);
  }
  for (const name of ["terraform", "tofu"]) {
    writeFileSync(join(bin, name), PROGRAM);
    chmodSync(join(bin, name), 0o755);
  }
  addFor(home, "terraform");
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const answer = (files: Readonly<Record<string, unknown>>) => {
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(
      join(answers, name),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
};
const PLAN = { format_version: "1.2", terraform_version: "1.17.3" };
beforeEach(() => {
  rmSync(answers, { recursive: true });
  mkdirSync(answers);
  answer({
    log: "",
    lines: "",
    errors: "",
    code: "0",
    plan: PLAN,
    text: "\nNo changes. Your infrastructure matches the configuration.\n",
    state: PLAN,
    outputs: "",
  });
  rmSync(shop, { recursive: true });
  mkdirSync(shop);
  writeFileSync(
    join(shop, ".terraform.lock.hcl"),
    'provider "registry.terraform.io/hashicorp/null" {\n  version = "3.2.4"\n}\n',
  );
});
const log = () => readFileSync(join(answers, "log"), "utf8").trim().split("\n");

const run = async (
  name: string,
  input: object = {},
  more: { speed?: number; suco?: typeof asProgram } = {},
) => {
  const { suco, ...around } = more;
  const { output } = await runAbility(
    name,
    { folder: "shop", ...input },
    { folder: home, env, ...around },
    suco,
  );
  // The plan has all secrets in it.
  expect(readdirSync(temporary)).toEqual([]);
  return output;
};
const failure = (reason: string) => ({
  error: { _tag: "TerraformFailed", reason: expect.stringContaining(reason) },
});

const change = (
  address: string,
  actions: ReadonlyArray<string>,
  more: object = {},
  about: object = {},
) => ({
  address,
  mode: address.startsWith("data.") ? "data" : "managed",
  type: "terraform_data",
  change: {
    actions,
    before: null,
    after: null,
    after_unknown: {},
    before_sensitive: {},
    after_sensitive: {},
    ...more,
  },
  ...about,
});
const planWith = (more: object, text = "") => {
  answer({ plan: { ...PLAN, ...more }, text });
};
/** A block as in the text of a plan. */
const block = (title: string, ...lines: ReadonlyArray<string>) =>
  [`  # ${title}`, '  ~ resource "a" "b" {', ...lines, "    }\n\n"].join("\n");

test("a plan says what it deletes and replaces first, with the text of Terraform", async () => {
  planWith(
    {
      applyable: true,
      complete: true,
      resource_changes: [
        change("terraform_data.same", ["no-op"]),
        change("terraform_data.new", ["create"]),
        change("data.local_file.later", ["read"]),
        change(
          "terraform_data.moved",
          ["no-op"],
          {},
          { previous_address: "terraform_data.old" },
        ),
        change("random_id.known", ["no-op"], { importing: { id: "p-9hUg" } }),
        change("random_pet.kept", ["forget"]),
        change('module.a.terraform_data.b["x"]', ["update"]),
        change("random_pet.name", ["delete", "create"]),
        change("null_resource.many", ["create", "delete"]),
        change("null_resource.many[1]", ["delete"]),
        change("null_resource.many", ["delete"], {}, { deposed: "0a1b2c3d" }),
        change("terraform_data.strange", ["create", "forget"]),
      ],
      resource_drift: [
        change("local_file.config", ["delete"], { before: { id: "1" } }),
        change("random_pet.name", ["update"], {
          before: { size: 1, tags: ["a"], same: { x: 1 } },
          after: { size: 9, tags: [], same: { x: 1 } },
        }),
      ],
      output_changes: { name: { actions: ["update"] } },
      checks: [
        { address: { to_display: "check.small" }, status: "fail" },
        { address: { to_display: "check.later" }, status: "unknown" },
        { address: { to_display: "check.good" }, status: "pass" },
      ],
      variables: { size: { value: 2 } },
      action_invocations: [{ address: "action.local_command.hello" }],
      deferred_changes: [],
    },
    `
Note: Objects have changed outside of Terraform

${block("random_pet.name has changed", "      ~ size = 1 -> 9")}
Unless you have made equivalent changes to your configuration, the following
plan may include actions to undo or respond to these changes.

Terraform will perform the following actions:

${block('module.a.terraform_data.b["x"] will be updated in-place', "      ~ input = <<-EOT", "            # a line of a text", "          - x-1", "          + x-2", "        EOT")}
${block("null_resource.many (deposed object 0a1b2c3d) will be destroyed", "  # (left over from a partially-failed replacement of this instance)")}
${block("null_resource.many must be replaced")}
${block("null_resource.many[1] will be destroyed", "  # (because index [1] is out of range for count)")}
  # random_pet.kept will be removed from the OpenTofu state but will not be destroyed
  . resource "random_pet" "kept" {
    id = "divine-ghost"
}

${block("random_pet.name must be replaced", '      ~ id     = "calm-cat" -> (known after apply)', "      + prefix = (known after apply)", "      ~ length = 2 -> 3 # forces replacement")}
${block("terraform_data.old has moved to terraform_data.moved")}
${block("terraform_data.new will be created", "      + id    = (known after apply)", '      + input = "m"')}
Plan: 3 to add, 1 to change, 4 to destroy.

Changes to Outputs:
  ~ name = "calm-cat" -> (known after apply)
`,
  );
  const warning = (summary: string, more = {}) =>
    JSON.stringify({
      type: "diagnostic",
      diagnostic: { severity: "warning", summary, ...more },
    });
  answer({
    lines: [
      '{"@level":"info","terraform":"1.17.3","type":"version","ui":"1.3"}',
      warning("Check block assertion failed", {
        detail: "The size 2 is too large",
        range: { filename: "main.tf", start: { line: 49, column: 21 } },
      }),
      warning("Old", { detail: "token=of-nobody-1" }),
      "",
    ].join("\n"),
  });
  const has = (address: string, action: string, ...lines: Array<string>) => ({
    address,
    action,
    text: lines.join("\n"),
  });
  const start = '  ~ resource "a" "b" {';
  expect(await run(PREVIEW, { varFiles: ["a b.tfvars"] })).toEqual({
    program: "terraform 1.17.3",
    workspace: "production",
    counts: {
      delete: 2,
      replace: 2,
      forget: 1,
      update: 1,
      import: 1,
      move: 1,
      create: 1,
      read: 1,
      "create,forget": 1,
    },
    first: [
      has(
        "null_resource.many[1]",
        "delete",
        "# null_resource.many[1] will be destroyed",
        start,
        "  # (because index [1] is out of range for count)",
        "    }",
      ),
      has(
        "null_resource.many",
        "delete",
        "# null_resource.many (deposed object 0a1b2c3d) will be destroyed",
        start,
        "  # (left over from a partially-failed replacement of this instance)",
        "    }",
      ),
      has(
        "random_pet.name",
        "replace",
        "# random_pet.name must be replaced",
        start,
        '      ~ id     = "calm-cat" -> (known after apply)',
        "      ~ length = 2 -> 3 # forces replacement",
        "    }",
      ),
      has(
        "null_resource.many",
        "replace",
        "# null_resource.many must be replaced",
        start,
        "    }",
      ),
      has(
        "random_pet.kept",
        "forget",
        "# random_pet.kept will be removed from the OpenTofu state but will not be destroyed",
        '  . resource "random_pet" "kept" {',
        '    id = "divine-ghost"',
        "}",
      ),
      has(
        'module.a.terraform_data.b["x"]',
        "update",
        '# module.a.terraform_data.b["x"] will be updated in-place',
        start,
        "      ~ input = <<-EOT",
        "            # a line of a text",
        "          - x-1",
        "          + x-2",
        "        EOT",
        "    }",
      ),
      has("random_id.known", "import", "Suco did not find its text"),
      has(
        "terraform_data.moved",
        "move",
        "# terraform_data.old has moved to terraform_data.moved",
        start,
        "    }",
      ),
      has(
        "terraform_data.new",
        "create",
        "# terraform_data.new will be created",
        start,
        '      + input = "m"',
        "    }",
      ),
      has("data.local_file.later", "read", "Suco did not find its text"),
      has(
        "terraform_data.strange",
        "create,forget",
        "Suco did not find its text",
      ),
    ],
    summary:
      'Plan: 3 to add, 1 to change, 4 to destroy.\n\nChanges to Outputs:\n  ~ name = "calm-cat" -> (known after apply)',
    drift: ["local_file.config: deleted", "random_pet.name: other size, tags"],
    checks: ["check.small: fail", "check.later: unknown"],
    warnings: [
      "main.tf:49: Check block assertion failed: The size 2 is too large",
      "Old: token=<hidden>",
    ],
    isComplete: true,
    notShown: ["action_invocations"],
  });
  const [, plan = "", mode, ...shows] = log();
  expect(plan).toMatch(
    /^terraform plan -input=false -json -lock-timeout=20s -out=\S+\/plan -refresh=true -refresh-only=false -destroy=false -detailed-exitcode=false -var-file=a b\.tfvars$/u,
  );
  // Nobody else can read the folder.
  expect(mode).toBe("drwx------");
  expect(shows).toEqual([
    expect.stringMatching(/^terraform show -no-color -json \S+\/plan$/u),
    expect.stringMatching(/^terraform show -no-color -json=false \S+\/plan$/u),
  ]);
});

test("no change is only an empty list if there is none, and a cut says how much is not there", async () => {
  expect(await run(PREVIEW)).toMatchObject({
    counts: {},
    first: [],
    summary: "No changes. Your infrastructure matches the configuration.",
    drift: [],
    isComplete: null,
  });
  const many = Array.from({ length: 60 }, (_, at) =>
    change(`a.b[${at}]`, ["create"]),
  );
  planWith(
    { complete: false, resource_changes: many },
    block("a.b[0] will be created", `      + a = "${"x".repeat(4000)}`),
  );
  expect(await run(PREVIEW)).toMatchObject({
    counts: { create: 60 },
    first: {
      length: 50,
      0: { text: expect.stringMatching(/x\n… and \d{4} more characters$/u) },
    },
    isComplete: false,
  });
});

test("a secret is hidden by its mark, by its value in another place, by its name and by its form", async () => {
  const key = "-----BEGIN KEY-----\nbWFkZSB1cA\n-----END KEY-----\n";
  const { change: update } = change("a.b", ["update"], {
    before: {
      list: ["made-up-value-1"],
      pin: "it",
      password: "nobody-pw-1",
      inner: '{"a":["of-json"]}',
    },
    after: {
      list: ["made-up-value-2"],
      longer: "made-up-value-22",
      key,
      json: '{"db":{"password":"nobody-pw-2"}}',
    },
    before_sensitive: { list: true, pin: true, inner: true },
    after_sensitive: { list: [true], longer: true, key: true },
  });
  planWith(
    {
      resource_changes: [
        { address: 'a.b["made-up-value-1"]', change: update },
        change("a.c", ["create"]),
      ],
      resource_drift: [
        change('a.b["made-up-value-3"]', ["update"], {
          before: { x: "made-up-value-3" },
          before_sensitive: { x: true },
        }),
      ],
      output_changes: {
        y: { actions: ["create"], after: "of-output", after_sensitive: true },
      },
      variables: { z: { value: "not-marked" }, v: { value: "of-variable" } },
      configuration: { root_module: { variables: { v: { sensitive: true } } } },
      checks: [
        {
          address: { to_display: 'a.b["made-up-value-1"]' },
          status: "unknown",
        },
      ],
    },
    `${block(
      'a.b["made-up-value-1"] will be updated in-place',
      '      ~ list = [ - "made-up-value-1", + "made-up-value-2" ]',
      '      + long = "made-up-value-22"',
      '      - pin  = "it" # it is',
      "      + key  = <<-EOT",
      "            -----BEGIN KEY-----",
      "            bWFkZSB1cA",
      "        EOT",
      '      + copy = "nobody-pw-1 and nobody-pw-2"',
      '      + url  = "postgres://app:nobody-pw@db/shop"',
      '      + z    = "not-marked of-variable of-json"',
      "      ~ gone = (sensitive value)",
    )}Changes to Outputs:\n  + y = "of-output"\n`,
  );
  answer({
    lines: problem("Old", "It has made-up-value-3 in it", "warning"),
  });
  expect(await run(PREVIEW)).toMatchObject({
    first: [
      {
        address: "a.b[(sensitive)]",
        text: `# a.b[(sensitive)] will be updated in-place
  ~ resource "a" "b" {
      ~ list = [ - (sensitive), + (sensitive) ]
      + long = (sensitive)
      - pin  = (sensitive) # it is
      + key  = <<-EOT
            (sensitive)
            (sensitive)
        EOT
      + copy = "(sensitive) and (sensitive)"
      + url  = "postgres://app:<hidden>@db/shop"
      + z    = "not-marked (sensitive) (sensitive)"
      ~ gone = (sensitive)
    }`,
      },
      { address: "a.c" },
    ],
    summary: "Changes to Outputs:\n  + y = (sensitive)",
    drift: ["a.b[(sensitive)]: deleted"],
    checks: ["a.b[(sensitive)]: unknown"],
    warnings: ["Old: It has (sensitive) in it"],
  });
});

test("a marked number and a short text are hidden as a word of their own", async () => {
  const text = (...parts: ReadonlyArray<string>) =>
    block("module.app.a.b will be updated in-place", ...parts);
  const { change: update } = change("a.b", ["update"], {
    after: {
      pin: 4711,
      word: "k9.z",
      user: "app",
      long: "LONG",
      lines: "abc\n  {\n    }\nk9zt\n",
    },
    after_sensitive: {
      pin: true,
      word: true,
      user: true,
      long: true,
      lines: true,
    },
    before: {
      two: 42,
      on: true,
      off: "false",
      token_ttl: 3600,
      same: "4711.000000000000",
    },
    before_sensitive: { two: true, on: true, off: true },
  });
  const plan = {
    ...PLAN,
    resource_changes: [{ address: "module.app.a.b", change: update }],
  };
  answer({
    // `JSON.stringify` cannot write such a number.
    plan: JSON.stringify(plan).replace('"LONG"', "999999999999999999"),
    text: text(
      "      ~ pin  = 4711 -> 4712",
      '      ~ text = "k9.z/4711 of app, my-app-1"',
      "      ~ long = 999999999999999999 -> 999999999999",
      "      ~ copy = <<-EOT",
      "            abc",
      "              {",
      "                }",
      "            abcd k9zt",
      "        EOT",
      '      ~ stay = "14711 4711_a k9.zz happy 42 false" # true, 3600',
      '      ~ off  = "false"',
    ),
  });
  answer({ lines: problem("The PIN 4711 is bad", "k9.z", "warning") });
  expect(await run(PREVIEW)).toMatchObject({
    first: [
      {
        address: "module.app.a.b",
        text: `# ${text(
          "      ~ pin  = (sensitive) -> 4712",
          '      ~ text = "(sensitive)/(sensitive) of (sensitive), my-(sensitive)-1"',
          "      ~ long = (sensitive) -> 999999999999",
          "      ~ copy = <<-EOT",
          "            (sensitive)",
          "              {",
          "                }",
          "            abcd (sensitive)",
          "        EOT",
          '      ~ stay = "14711 4711_a k9.zz happy 42 false" # true, 3600',
          "      ~ off  = (sensitive)",
        )
          .slice(4)
          .trim()}`,
      },
    ],
    warnings: ["The PIN (sensitive) is bad: (sensitive)"],
  });
});

test("a key can have the text of an old object in it", async () => {
  const address = 'a.b["x (deposed object ab12)"]';
  planWith(
    {
      resource_changes: [
        change(address, ["update"]),
        change(address, ["delete"], {}, { deposed: "0a1b2c3d" }),
      ],
    },
    `${block(`${address} (deposed object 0a1b2c3d) will be destroyed`)}${block(`${address} will be updated in-place`)}`,
  );
  expect(await run(PREVIEW)).toMatchObject({
    first: [
      { text: expect.stringContaining("0a1b2c3d) will be destroyed") },
      { text: expect.stringContaining('ab12)"] will be updated in-place') },
    ],
  });
});

const problem = (summary: string, detail: string, severity = "error") =>
  `${JSON.stringify({ "@level": "error", type: "diagnostic", diagnostic: { severity, summary, detail } })}\n`;

test("a plan that failed is an error, and not a list without changes", async () => {
  answer({
    code: "1",
    lines:
      problem(
        "Error acquiring the state lock",
        "Lock Info:\n  ID:        768b4e1d\n  Who:       ada@laptop",
      ) +
      problem("Only a warning", "", "warning") +
      problem("Another", "password=nobody1"),
  });
  expect(await run(PREVIEW)).toEqual({
    _tag: "AbilityFailed",
    ability: PREVIEW,
    error: {
      _tag: "TerraformFailed",
      reason:
        "Error acquiring the state lock: Lock Info:\n  ID:        768b4e1d\n  Who:       ada@laptop\n\nAnother: password=<hidden>",
    },
  });
  // It planned nothing.
  expect(log()).toHaveLength(3);
  answer({
    lines: "",
    errors:
      "\u001B[31mBackend initialization required\u001B[0m, password=nobody1",
  });
  expect(await run(PREVIEW)).toMatchObject(
    failure("Backend initialization required, password=<hidden>"),
  );
  answer({ errors: "" });
  expect(await run(PREVIEW)).toMatchObject(failure("terraform ended with 1"));
  answer({ code: "0", plan: { ...PLAN, format_version: "2.0" } });
  expect(await run(PREVIEW)).toMatchObject(failure("format_version"));
  expect(await run(PREVIEW, { folder: "gone" })).toMatchObject(
    failure(`No .terraform.lock.hcl in ${join(home, "gone")} says`),
  );
  rmSync(join(bin, "tofu"));
  expect(await run(PREVIEW, { program: "tofu" })).toMatchObject(
    failure("not found"),
  );
  writeFileSync(join(bin, "tofu"), PROGRAM);
  chmodSync(join(bin, "tofu"), 0o755);
});

test("the lock file says if a folder is for Terraform or for OpenTofu", async () => {
  const uses = async (...registries: ReadonlyArray<string>) => {
    writeFileSync(
      join(shop, ".terraform.lock.hcl"),
      registries.map((one) => `provider "${one}/a/b" {\n}\n`).join(""),
    );
    return await run(STATE);
  };
  expect(await uses("registry.terraform.io", "example.com")).toMatchObject({
    program: "terraform 1.17.3",
  });
  expect(await uses("registry.opentofu.org")).toMatchObject({
    program: "tofu 1.17.3",
  });
  const unclear = failure("Run `terraform init` or `tofu init` there first");
  expect(
    await uses("registry.terraform.io", "registry.opentofu.org"),
  ).toMatchObject(unclear);
  rmSync(join(shop, ".terraform.lock.hcl"));
  expect(await run(STATE)).toMatchObject(unclear);
  expect(await run(STATE, { program: "tofu" })).toMatchObject({
    program: "tofu 1.17.3",
  });
});

test("a state gives its addresses and outputs, or the values of one", async () => {
  const db = {
    address: "random_password.db",
    values: { length: 20, result: "made-up-value-5" },
    sensitive_values: { result: true },
  };
  const inner = { address: 'module.a.module.b.terraform_data.c["x"]' };
  answer({
    state: {
      ...PLAN,
      values: {
        outputs: { pin: { sensitive: true, value: "made-up-value-1" } },
        root_module: {
          resources: [db, { ...db, deposed_key: "0a1b2c3d" }],
          child_modules: [
            { child_modules: [{ resources: [inner] }] },
            { resources: [{ address: 'module.c.a["made-up-value-5"]' }] },
          ],
        },
      },
    },
    outputs: 'copy = "x made-up-value-1"\npin  = <sensitive>\n',
    one: `# random_password.db:\nresource "random_password" "db" {\n    note   = "${"n".repeat(21_000)}"\n}\n`,
  });
  const about = { program: "terraform 1.17.3", workspace: "production" };
  expect(await run(STATE, {}, { suco: asProgram })).toEqual({
    ...about,
    found: 4,
    resources: [
      "random_password.db",
      "random_password.db (the old one of a replacement, 0a1b2c3d)",
      inner.address,
      "module.c.a[(sensitive)]",
    ],
    text: 'copy = "x (sensitive)"\npin  = <sensitive>',
    truncated: false,
  });
  expect(log().at(-1)).toBe("terraform output -no-color -json=false");
  expect(await run(STATE, { address: "random_password.db" })).toMatchObject({
    found: 1,
    resources: ["random_password.db"],
    text: expect.stringMatching(/^# random_password\.db:[^]{19979}$/u),
    truncated: true,
  });
  expect(log().at(-1)).toBe(
    "terraform state show -no-color random_password.db",
  );
  rmSync(join(answers, "one"));
  expect(await run(STATE, { address: "random_password" })).toMatchObject(
    failure("No instance found for the given address!"),
  );
  // As after `terraform destroy`.
  answer({ state: { format_version: "1.0" }, outputs: "" });
  expect(await run(STATE)).toEqual({
    program: "terraform",
    workspace: "production",
    found: 0,
    resources: [],
    text: "",
    truncated: false,
  });
});

test("a plan that takes too long is stopped", async () => {
  answer({ slow: "" });
  expect(await run(PREVIEW, {}, { speed: 2000 })).toMatchObject(
    failure("not ready in 15 minutes"),
  );
  expect(log().at(-1)).toBe("stopped");
});

test("after a stop or a crash of Suco, no lock and no plan stay", async () => {
  for (const [signal, last] of [
    ["SIGTERM", "stopped"],
    ["SIGKILL", "released"],
  ] as const) {
    answer({ slow: "", log: "" });
    const suco = Bun.spawn(
      [process.execPath, MAIN, "run", PREVIEW, "--input", '{"folder":"shop"}'],
      {
        cwd: home,
        env: { ...env, HOME: home, SUCO_DATA: "memory" },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    while (!log().includes("waits")) {
      await Bun.sleep(20);
    }
    expect(readdirSync(temporary)).toHaveLength(1);
    suco.kill(signal);
    await suco.exited;
    while (readdirSync(temporary).length > 0) {
      await Bun.sleep(20);
    }
    expect(log()).toContain(last);
  }
  expect(existsSync(join(answers, "plan"))).toBe(true);
});
