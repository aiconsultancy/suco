import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addFor } from "./fixtures/add.ts";
import { fileChange } from "./fixtures/file-change.ts";
import { runAbility } from "./fixtures/run.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);

/**
 * An agent that keeps how it was started, prints the file `say`, does what is in the file `do`, and
 * ends with the code in the file `code`.
 */
const AGENT = `#!/bin/sh
cd "$HOME/fakes"
cat >task
printf '%s\\n' "\${0##*/}" "$@" >args
env >env
cd - >cwd
fakes="$HOME/fakes"
if [ -f "$fakes/say" ]; then cat "$fakes/say"; fi
if [ -f "$fakes/do" ]; then . "$fakes/do"; fi
if [ -f "$fakes/code" ]; then exit "$(cat "$fakes/code")"; fi
`;

const home = realpathSync(mkdtempSync(join(tmpdir(), "suco-agents-")));
const templateShop = join(home, ".template-shop");
const fakes = join(home, "fakes");
const shop = join(home, "shop");
const write = (name: string, text: string) => {
  mkdirSync(dirname(join(home, name)), { recursive: true });
  writeFileSync(join(home, name), text);
};
const read = (name: string) => readFileSync(join(home, name), "utf8");
const env = {
  PATH: `${join(home, "bin")}:${process.env["PATH"] ?? ""}`,
  HOME: home,
  SUCO_DATA: "memory",
  GIT_CONFIG_NOSYSTEM: "1",
};
const gitIn = (cwd: string, ...args: ReadonlyArray<string>) => {
  const { stdout, stderr, exitCode } = Bun.spawnSync(["git", ...args], {
    cwd,
    env,
  });
  if (exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}\n${String(stderr)}`);
  }
  return String(stdout).trim();
};
const git = (...args: ReadonlyArray<string>) => gitIn(shop, ...args);
const command = (ability: string, input: object) => [
  process.execPath,
  MAIN,
  "run",
  ability,
  "--input",
  JSON.stringify({ agent: "claude", folder: shop, task: "Look", ...input }),
];
const ask = async (
  input: object,
  more: Readonly<Record<string, string>> = {},
  name = "ask-coding-agent",
) => {
  const given = { agent: "claude", folder: shop, task: "Look", ...input };
  // An agent has 2 seconds in one of the tests, and 5 more until Suco ends it.
  return (
    await runAbility(name, given, {
      folder: home,
      env: { ...env, ...more },
      speed: 4,
    })
  ).output;
};
const change = (input: object, more?: Readonly<Record<string, string>>) =>
  ask(input, more, "run-coding-agent");
const refused = (reason: string) => ({
  error: { _tag: "AgentNotStarted", reason: expect.stringContaining(reason) },
});

/** As https://code.claude.com/docs/en/agent-sdk/typescript#message-types has them. */
const claude = (...events: ReadonlyArray<object>) =>
  [
    { type: "system", subtype: "init", session_id: "s-1", tools: ["Read"] },
    ...events.map((event) => ({ session_id: "s-1", uuid: "u", ...event })),
  ]
    .map((event) => `${JSON.stringify(event)}\n`)
    .join("");
const says = (text: string, parent: string | null = null) => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: {
    id: "msg_1",
    role: "assistant",
    content: [
      { type: "text", text },
      { type: "tool_use", id: "t", name: "Read", input: {} },
    ],
  },
});
const result = (text: string, more = {}) => ({
  type: "result",
  subtype: "success",
  is_error: false,
  duration_ms: 1,
  num_turns: 1,
  result: text,
  total_cost_usd: 0.1,
  permission_denials: [],
  ...more,
});
/** The variables in the output of `env`, without those that a shell adds. */
const namesIn = (output: string) =>
  output
    .split("\n")
    .map((line) => line.split("=")[0] ?? "")
    .filter((name) => !["", "_", "PWD", "OLDPWD", "SHLVL"].includes(name))
    .toSorted();
/** The sample of https://learn.chatgpt.com/docs/non-interactive-mode. */
const CODEX = `{"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}
{"type":"turn.started"}
{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","status":"in_progress"}}
{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"I look at the files."}}
{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"Repo contains docs, sdk, and examples directories."}}
`;
const CODEX_END = `{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122,"reasoning_output_tokens":0}}
`;
/** What `opencode run --format json` of version 2 prints. */
const opencode = (type: string, more: object) =>
  `${JSON.stringify({ type, timestamp: 1, sessionID: "ses_1", ...more })}\n`;
/** Each step of an agent has an end, and only the last one has this reason. */
const step = (reason: string) =>
  opencode("step_start", { part: { type: "step-start" } }) +
  opencode("step_finish", { part: { type: "step-finish", reason } });
const part = (messageID: string, text: string) =>
  opencode("text", {
    part: { id: "prt_1", sessionID: "ses_1", messageID, type: "text", text },
  });

beforeAll(() => {
  addFor(home, "coding-agents");
  write(".template-shop/main.ts", "1");
  write(".template-shop/docs/a b.md", "a");
  write(".template-shop/.gitignore", "dist\n");
  gitIn(templateShop, "init", "-q", "-b", "main");
  gitIn(templateShop, "config", "user.name", "Ana");
  gitIn(templateShop, "config", "user.email", "1+ana@users.noreply.github.com");
  gitIn(templateShop, "add", ".");
  gitIn(templateShop, "commit", "-qm", "The shop");
});
beforeEach(() => {
  for (const name of ["bin", "fakes", "shop", "notes"]) {
    rmSync(join(home, name), { recursive: true, force: true });
  }
  for (const name of ["claude", "codex", "opencode"]) {
    write(`bin/${name}`, AGENT);
    chmodSync(join(home, "bin", name), 0o755);
  }
  mkdirSync(fakes);
  write("fakes/say", claude(says("Hm."), result("It is good.")));
  cpSync(templateShop, shop, { recursive: true });
});
afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

const argsOf = async (ability: typeof ask, agent: string) => {
  await ability({ agent, task: "--help $(x)\n'é'", model: "a/b#c" });
  expect(read("fakes/task")).toBe("--help $(x)\n'é'");
  expect(read("fakes/cwd").trim()).toBe(shop);
  return read("fakes/args").trim().split("\n").join(" ");
};

test("an agent that only reads has no tools for more, and loads no settings of the project", async () => {
  expect(await argsOf(ask, "claude")).toBe(
    "claude --print --output-format=stream-json --verbose --no-chrome --restricted --strict-mcp-config --disable-slash-commands --tools=Read,Glob,Grep --disallowedTools=mcp__* --permission-mode=dontAsk --model=a/b#c",
  );
  expect(await argsOf(ask, "codex")).toBe(
    "codex exec --json --skip-git-repo-check --web-search=disabled --sandbox=read-only --ignore-user-config --ignore-rules --disable=hooks --disable=apps --disable=plugins --model=a/b#c",
  );
  expect(await argsOf(ask, "opencode")).toBe(
    "opencode run --standalone --format=json --agent=suco-reader --model=a/b#c",
  );
  const variables = read("fakes/env");
  const config = /^OPENCODE_CONFIG_CONTENT=(\{.*?^\s*\})$/msu.exec(variables);
  const { agents, policies } = JSON.parse(config?.[1] ?? "");
  const rules: ReadonlyArray<Record<string, string>> =
    agents["suco-reader"].permissions;
  expect(rules[0]).toEqual({ action: "*", resource: "*", effect: "deny" });
  const allowed = rules.filter(({ effect }) => effect === "allow");
  expect(allowed.map(({ action }) => action)).toEqual(["read", "glob", "grep"]);
  expect(policies).toEqual([
    { action: "mcp.use", resource: "*", effect: "deny" },
    { action: "plugin.use", resource: "*", effect: "deny" },
  ]);
  expect(variables).toContain("OPENCODE_DISABLE_PROJECT_CONFIG=1");
}, 60_000);

test("an agent that changes files gets no more than it needs", async () => {
  expect(await argsOf(change, "claude")).toBe(
    "claude --print --output-format=stream-json --verbose --no-chrome --permission-mode=auto --permission-prompts=none --model=a/b#c",
  );
  expect(await argsOf(change, "codex")).toBe(
    "codex exec --json --skip-git-repo-check --web-search=disabled --sandbox=workspace-write --model=a/b#c",
  );
  expect(await argsOf(change, "opencode")).toBe(
    "opencode run --standalone --format=json --model=a/b#c",
  );
  expect(read("fakes/env")).not.toContain("OPENCODE_");
}, 60_000);

const SEE_MORE = "To see why, start it in this folder yourself";
const noEnd = (end: string, reason = SEE_MORE) =>
  `The agent did not say that its turn ended well (${end}). ${reason}`;
test.each<[string, string, string, string | undefined, object]>([
  [
    "Claude that is done",
    "claude",
    claude(says("Hm."), result("It is good.")),
    undefined,
    { ok: true, answer: "It is good.", session: "s-1" },
  ],
  [
    "Claude that waited for work in the background",
    "claude",
    claude(result("The answer."), result(""), result("And the tests pass.")),
    undefined,
    { ok: true, answer: "The answer.\n\nAnd the tests pass." },
  ],
  [
    "Claude without a sign-in, which is a success with an error",
    "claude",
    claude(
      { ...says("Please run /login"), error: "authentication_failed" },
      result("Please run /login", { is_error: true }),
    ),
    undefined,
    {
      ok: false,
      answer: "",
      problem: noEnd("exit code 0", "It is not signed in, or its key is wrong"),
      session: "s-1",
    },
  ],
  [
    "Claude that stopped",
    "claude",
    claude({
      type: "result",
      subtype: "error_max_turns",
      is_error: true,
      errors: ["Too many turns"],
    }),
    "1",
    { ok: false, problem: noEnd("exit code 1") },
  ],
  [
    "Codex that is done, with a last line that has no end",
    "codex",
    `${CODEX}${CODEX_END.trimEnd()}`,
    undefined,
    {
      ok: true,
      answer: "Repo contains docs, sdk, and examples directories.",
      session: "0199a213-81c0-7800-8aa1-bbab2a035a53",
    },
  ],
  [
    "Codex that failed",
    "codex",
    `${CODEX}{"type":"error","message":"Reconnecting"}\n{"type":"turn.failed","error":{"message":"You have no credit"}}\n`,
    "1",
    {
      ok: false,
      problem: noEnd(
        "exit code 1",
        "The limit of the subscription or of the account is reached",
      ),
    },
  ],
  [
    "Codex that tried again",
    "codex",
    `${CODEX}{"type":"error","message":"401 Unauthorized"}\n${CODEX_END}`,
    undefined,
    { ok: true, answer: expect.stringContaining("Repo contains") },
  ],
  [
    "Codex that could not start",
    "codex",
    '{"type":"error","message":"401 Unauthorized"}\n{"type":"error","message":"The model x does not exist"}\n{"type":"error","message":"x"}\n',
    "1",
    {
      ok: false,
      problem: noEnd("exit code 1", "It does not have this model"),
    },
  ],
  [
    "OpenCode that is done",
    "opencode",
    part("msg_1", "I look.") +
      step("tool-calls") +
      part("msg_2", "It is") +
      part("msg_2", "good.") +
      step("stop"),
    undefined,
    { ok: true, answer: "It is\n\ngood.", session: "ses_1" },
  ],
  [
    "OpenCode without a session",
    "opencode",
    opencode("error", {
      sessionID: "",
      error: { type: "unknown", message: "No such model" },
    }),
    "1",
    {
      ok: false,
      answer: "",
      problem: noEnd("exit code 1", "It does not have this model"),
    },
  ],
  [
    "a version with other events",
    "codex",
    "Hello\n{}\n",
    undefined,
    { ok: false, answer: "", problem: noEnd("exit code 0") },
  ],
  [
    "Claude that only started",
    "claude",
    claude(says("Hm.")),
    undefined,
    { ok: false, answer: "Hm.", problem: noEnd("exit code 0"), session: "s-1" },
  ],
  [
    "Codex that only started",
    "codex",
    CODEX,
    undefined,
    { ok: false, problem: noEnd("exit code 0") },
  ],
  [
    "OpenCode that only started",
    "opencode",
    opencode("step_start", { part: {} }) + part("msg_1", "I look."),
    undefined,
    { ok: false, answer: "I look.", problem: noEnd("exit code 0") },
  ],
  [
    "OpenCode that wanted to do more",
    "opencode",
    step("stop") + part("msg_1", "I look.") + step("tool-calls"),
    undefined,
    { ok: false, answer: "I look.", problem: noEnd("exit code 0") },
  ],
  [
    "Claude that is done, but not in the background",
    "claude",
    claude(result("The answer."), result("x", { is_error: true })),
    undefined,
    { ok: false, answer: "The answer.", problem: noEnd("exit code 0") },
  ],
  [
    "Codex that is done, and then fails",
    "codex",
    `${CODEX}${CODEX_END}`,
    "7",
    { ok: false, problem: `The agent failed (exit code 7). ${SEE_MORE}` },
  ],
  [
    "Codex that ended in the middle",
    "codex",
    CODEX,
    "7",
    { ok: false, problem: noEnd("exit code 7") },
  ],
  ["no output", "codex", "", "7", { ok: false, problem: noEnd("exit code 7") }],
])(
  "the result of %s",
  async (_, agent, say, code, expected) => {
    write("fakes/say", say);
    if (code !== undefined) {
      write("fakes/code", code);
    }
    const output = await ask({ agent });
    expect(output).toMatchObject(expected);
    expect(output).toHaveProperty("seconds", expect.any(Number));
    if (!("session" in expected)) {
      return;
    }
    expect(Object.keys(expected).includes("problem")).toBe(
      Object.hasOwn(Object(output), "problem"),
    );
  },
  60_000,
);

test("what the agent says about an error never comes out", async () => {
  const key = "sk-ant-synthetic-1";
  const variables = { ANTHROPIC_API_KEY: key };
  write("fakes/say", "");
  write("fakes/code", "1");
  for (const [error, reason] of [
    ["error: unknown option '--restricted'", "This version does not know"],
    ["HTTP 401\nRetry later", "It is not signed in"],
    [`the key ${key} is private`, SEE_MORE],
  ]) {
    write("fakes/do", `echo "${error}" >&2`);
    expect(await ask({}, variables)).toEqual({
      ok: false,
      answer: "",
      problem: expect.stringContaining(noEnd("exit code 1", reason)),
      seconds: expect.any(Number),
    });
  }
  // The answer can have the key too.
  rmSync(join(fakes, "code"));
  write("fakes/say", claude(result(`Your key is ${key}.`)));
  expect(await ask({}, variables)).toMatchObject({
    ok: true,
    answer: "Your key is <redacted>.",
  });
  write("fakes/do", "kill -KILL $$");
  expect(await ask({})).toMatchObject({
    ok: false,
    problem: `The agent failed (SIGKILL). ${SEE_MORE}`,
  });
}, 60_000);

test("the files have what Git says before and after the run", async () => {
  write("shop/open.ts", "not in Git yet");
  write("shop/main.ts", "changed before");
  write("shop/docs/a b.md", "changed before");
  write(
    "fakes/do",
    `cd ..; echo 2 >>main.ts; git checkout -q "docs/a b.md"; mkdir dist; echo 1 >dist/ignored
echo 1 >docs/new.md; echo 1 >-n; echo 1 >"$(printf 'two\\nlines')"; git mv .gitignore -- -moved`,
  );
  // In a Git hook, these are about another repository.
  const hook = { GIT_DIR: join(home, "gone"), GIT_INDEX_FILE: "gone" };
  expect(await change({ folder: join(shop, "docs") }, hook)).toEqual({
    ok: true,
    answer: "It is good.",
    seconds: expect.any(Number),
    session: "s-1",
    files: [
      { path: "-moved", before: null, after: "A " },
      { path: "-n", before: null, after: "??" },
      { path: ".gitignore", before: null, after: "D " },
      { path: "dist/", before: null, after: "??" },
      { path: "docs/a b.md", before: " M", after: null },
      { path: "docs/new.md", before: null, after: "??" },
      { path: "main.ts", before: " M", after: " M" },
      { path: "open.ts", before: "??", after: "??" },
      { path: "two\nlines", before: null, after: "??" },
    ],
  });
}, 60_000);

test("Git gets no keys, and does not run the program that a repository names", async () => {
  const program = (name: string, text: string) => {
    write(`bin/${name}`, `#!/bin/sh\n${text}\n`);
    chmodSync(join(home, "bin", name), 0o755);
  };
  program("monitor", 'echo 1 >"$HOME/fakes/monitor"');
  git("config", "core.fsmonitor", join(home, "bin/monitor"));
  git("status");
  expect(existsSync(join(fakes, "monitor"))).toBe(true);
  rmSync(join(fakes, "monitor"));

  program(
    "git",
    `echo "$@" >>"$HOME/fakes/git"; env >>"$HOME/fakes/git-env"; exec "${Bun.which("git") ?? ""}" "$@"`,
  );
  const more = { XDG_CONFIG_HOME: "/x", ANTHROPIC_API_KEY: "sk-synthetic-1" };
  expect(await change({}, more)).toMatchObject({ ok: true, files: [] });
  expect(existsSync(join(fakes, "monitor"))).toBe(false);
  const calls = read("fakes/git").trim().split("\n");
  expect(calls).toHaveLength(2);
  for (const call of calls) {
    expect(call).toContain("--no-optional-locks -c core.fsmonitor=false");
  }
  expect(namesIn(read("fakes/git-env"))).toEqual(
    ["HOME", "PATH", "XDG_CONFIG_HOME"].flatMap((name) => [name, name]),
  );
}, 60_000);

test("much output does not fill the memory, and a line that is too long is left out", () => {
  // The first one is just over the limit, so its end comes with its line break. The last one has no end.
  const short = JSON.stringify(result("")).length;
  const long = [1_000_001 - short, 1_100_000].map(
    (length) => `${JSON.stringify(result("x".repeat(length)))}\n`,
  );
  write("fakes/long", long.join(""));
  write("fakes/event", JSON.stringify(says("x".repeat(4000))));
  write(
    "fakes/do",
    `cat "$fakes/long"; yes "$(cat "$fakes/event")" | head -n 125000; tr '\\0' x </dev/zero | head -c 300000000`,
  );
  // On Linux the child can inherit the test runner's RSS at spawn. Start it from a fresh Bun.
  const measure = `
    const cli = Bun.spawnSync(process.argv.slice(1), { stdout: "inherit" });
    if (!cli.success) {
      console.error("CLI failed:", cli.signalCode ?? cli.exitCode, String(cli.stderr));
      if (cli.signalCode) process.kill(process.pid, cli.signalCode);
      process.exit(cli.exitCode ?? 1);
    }
    console.error(cli.resourceUsage.maxRSS);
  `;
  const { stdout, stderr, success } = Bun.spawnSync(
    [process.execPath, "-e", measure, ...command("ask-coding-agent", {})],
    { cwd: home, env },
  );
  expect(success, String(stderr)).toBe(true);
  expect(JSON.parse(String(stdout))).toMatchObject({
    ok: true,
    answer: "It is good.",
  });
  // Keeping all decoded events in memory takes more than 1 GB.
  expect(JSON.parse(String(stderr))).toBeLessThan(1_000_000_000);
}, 60_000);

test("an agent can change files only in a Git repository, and can read everywhere", async () => {
  write("notes/a.md", "a");
  const folder = join(home, "notes");
  expect(await change({ folder })).toMatchObject(
    refused("not a git repository"),
  );
  expect(existsSync(join(fakes, "args"))).toBe(false);
  expect(await ask({ folder })).toMatchObject({ ok: true });
  // The agent can break the repository. That is not the same as no change.
  write("fakes/do", "rm -rf .git");
  expect(await change({})).toMatchObject({
    ok: true,
    answer: "It is good.",
    files: null,
  });
}, 60_000);

test("nothing starts without a folder, a program or a good input", async () => {
  expect(await ask({ folder: join(home, "gone") })).toMatchObject(
    refused("gone"),
  );
  expect(await ask({ folder: join(shop, "main.ts") })).toMatchObject(
    refused(""),
  );
  rmSync(join(home, "bin/claude"));
  expect(await ask({}, { PATH: join(home, "bin") })).toMatchObject(
    refused("Is claude in the PATH?"),
  );
  for (const wrong of [
    { model: "--dangerously-skip-permissions" },
    { task: "" },
    { agent: "sh" },
    { timeoutSeconds: 0 },
  ]) {
    expect(await ask(wrong)).toMatchObject({ _tag: "InvalidAbilityInput" });
  }
  expect(existsSync(join(fakes, "args"))).toBe(false);
}, 60_000);

test("the agent gets only the variables that it needs", async () => {
  const more = {
    LC_ALL: "C",
    XDG_CONFIG_HOME: join(home, ".config"),
    SSH_AUTH_SOCK: "/tmp/agent",
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    ANTHROPIC_API_KEY: "sk-ant-synthetic-1",
    CODEX_API_KEY: "sk-synthetic-2",
    DATABASE_URL: "postgres://ana:synthetic@db",
    GITHUB_TOKEN: "synthetic-3",
    EDITOR: "vi",
  };
  const namesFor = async (ability: typeof ask, agent: string) => {
    await ability({ agent }, more);
    return namesIn(read("fakes/env"));
  };
  const all = ["HOME", "LC_ALL", "PATH", "SUCO_CODING_AGENT"];
  const claudeOwn = ["ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR"];
  expect(await namesFor(ask, "claude")).toEqual(
    [...all, ...claudeOwn, "XDG_CONFIG_HOME"].toSorted(),
  );
  expect(read("fakes/env")).toContain("ANTHROPIC_API_KEY=sk-ant-synthetic-1\n");
  expect(await namesFor(change, "codex")).toEqual(
    [
      ...all,
      "CODEX_API_KEY",
      "CODEX_HOME",
      "SSH_AUTH_SOCK",
      "XDG_CONFIG_HOME",
    ].toSorted(),
  );
}, 60_000);

test("no agent starts without a key that is set but cannot be read", async () => {
  rmSync(join(fakes, "args"), { force: true });
  // An imitation, so that the test never asks the real 1Password.
  writeFileSync(join(home, "bin/op"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  expect(
    await ask({}, { ANTHROPIC_API_KEY: "op://vault/item/field" }),
  ).toMatchObject({
    error: {
      _tag: "SecretMissing",
      secret: "ANTHROPIC_API_KEY",
      isSet: true,
    },
  });
  expect(existsSync(join(fakes, "args"))).toBe(false);
}, 60_000);

const LOOP = "while :; do sleep 1; done";
/** The agent and a program of it do not want to stop. */
const STUBBORN = `trap "" TERM
sh -c 'trap "" TERM; echo $$ >"$HOME/fakes/pid"; ${LOOP}' &
`;
const pid = () => Number(read("fakes/pid"));
const isAlive = () => {
  try {
    process.kill(pid(), 0);
    return true;
  } catch {
    return false;
  }
};

test("when the time is up, the agent and its programs stop, and what it said stays", async () => {
  write(
    "fakes/say",
    claude(says("I work on it."), says("From a helper.", "t")),
  );
  write("fakes/do", `${STUBBORN}echo 1 >half.ts; ${LOOP}`);
  expect(await change({ timeoutSeconds: 2 })).toMatchObject({
    ok: false,
    problem: "The time is up",
    answer: "I work on it.",
    session: "s-1",
    seconds: 2,
    files: [{ path: "half.ts", before: null, after: "??" }],
  });
  expect(isAlive()).toBe(false);
}, 60_000);

test("what an agent leaves behind stops too, and does not keep Suco waiting", async () => {
  write("fakes/do", 'sleep 300 & echo $! >"$HOME/fakes/pid"');
  expect(await ask({})).toMatchObject({ ok: true, answer: "It is good." });
  expect(isAlive()).toBe(false);
  // One that has left the group goes on, as the documentation says.
  write("fakes/do", 'setsid sleep 300 & echo $! >"$HOME/fakes/pid"; sleep 0.2');
  expect(await ask({})).toMatchObject({ ok: true, answer: "It is good." });
  expect(isAlive()).toBe(true);
  process.kill(pid());
}, 60_000);

test("the agent stops if Suco stops", async () => {
  write("fakes/do", `${STUBBORN}${LOOP}`);
  const running = Bun.spawn(command("ask-coding-agent", {}), {
    cwd: home,
    env,
    stdout: "ignore",
    stderr: "ignore",
  });
  await fileChange(
    fakes,
    () => existsSync(join(fakes, "pid")) && pid() > 0,
    running.exited,
  );
  running.kill("SIGTERM");
  await running.exited;
  expect(isAlive()).toBe(false);
}, 60_000);

test("an agent of Suco cannot start another agent", async () => {
  const input = JSON.stringify({ agent: "codex", folder: shop, task: "More" });
  // Without the first command, a mistake here would start agents without an end.
  write(
    "fakes/do",
    `rm "$HOME/fakes/do"; "${process.execPath}" "${MAIN}" run run-coding-agent --input '${input}' 2>"$HOME/fakes/inner"`,
  );
  expect(await ask({})).toMatchObject({ ok: true });
  expect(JSON.parse(read("fakes/inner"))).toMatchObject(
    refused("cannot start another agent"),
  );
  expect(read("fakes/args")).toStartWith("claude");
}, 60_000);
