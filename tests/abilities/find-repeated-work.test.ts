import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { ConfigProvider, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { FindRepeatedWork } from "../../src/abilities/find-repeated-work/contract.ts";
import { FindRepeatedWorkLive } from "../../src/abilities/find-repeated-work/live.ts";
import { stepsIn } from "../../src/abilities/find-repeated-work/steps.ts";
import { RunLog } from "../../src/runs/index.ts";

const NOW = Date.parse("2026-03-31T12:00:00.000Z");
const DAY = 86_400_000;
const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY);

let calls = 0;
/** Each call has its own time. */
const callAt = (daysAgo: number) => {
  calls += 1;
  return new Date(at(daysAgo).getTime() + calls);
};

let root = "";
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "suco-repeated-"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

const homeWith = async (name: string, files: Record<string, string>) => {
  const home = join(root, name);
  await mkdir(home, { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    await Bun.write(join(home, path), content);
  }
  return home;
};

const find = (home: string, input: { days?: number; minTimes?: number }) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const findRepeatedWork = yield* FindRepeatedWork;
      return yield* findRepeatedWork(input);
    }).pipe(
      Effect.provide(
        FindRepeatedWorkLive.layer.pipe(
          Layer.provide([
            RunLog.layerNoop,
            BunServices.layer,
            ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home })),
          ]),
          Layer.provideMerge(TestClock.layer()),
        ),
      ),
    ),
  );

const claude = (command: string, daysAgo = 1, cwd = "/work/a") =>
  JSON.stringify({
    type: "assistant",
    timestamp: callAt(daysAgo).toISOString(),
    cwd,
    message: {
      content: [
        { type: "text", text: "git stash" },
        { type: "tool_use", name: "Bash", input: { command } },
      ],
    },
  });

const codex = (payload: unknown, daysAgo = 1) =>
  JSON.stringify({ timestamp: callAt(daysAgo).toISOString(), payload });

const openCode = async (
  home: string,
  names: readonly [parts: string, sessions: string],
  inputs: ReadonlyArray<unknown>,
  daysAgo = 1,
) => {
  const directory = join(home, ".local/share/opencode");
  await mkdir(directory, { recursive: true });
  const db = new Database(join(directory, "opencode.db"), { create: true });
  const [parts, sessions] = names;
  db.run("PRAGMA journal_mode = WAL");
  db.run(`CREATE TABLE ${sessions} (id TEXT, directory TEXT)`);
  db.run(
    `CREATE TABLE ${parts} (session_id TEXT, time_created INTEGER, data TEXT)`,
  );
  db.run(`INSERT INTO ${sessions} VALUES ('one', '/work/b')`);
  for (const input of inputs) {
    db.run(`INSERT INTO ${parts} VALUES ('one', ?, ?)`, [
      callAt(daysAgo).getTime(),
      JSON.stringify({ type: "tool", state: { input } }),
    ]);
  }
  db.run(`INSERT INTO ${parts} VALUES ('one', ?, ?)`, [
    at(daysAgo).getTime(),
    JSON.stringify({ type: "text", text: "git stash" }),
  ]);
  db.close();
};

test.each([
  ["git add . && git commit -m 'a; docker push b'", ["git add", "git commit"]],
  ["cd /x; A=1 B='2 3' timeout -k 5 60 git -C /y push", ["git push"]],
  ["flock /tmp/lock bun run test:e2e | tee log", ["bun run test:e2e"]],
  ["if ! gh pr view 12; then gh pr create; fi", ["gh pr view", "gh pr create"]],
  ["cat > a <<'EOF'\ngit push\nEOF\nmake check 2>&1", ["make check"]],
  ["sudo /usr/bin/docker push a", ["docker push"]],
  ["/usr/local/bin/terraform \\\n  plan # git push", ["terraform plan"]],
  ["for f in a b; do docker build $f; done", ["docker build"]],
  ["docker compose -f dev.yml up -d", ["docker compose up"]],
  ["check() { bun test; }\ncheck; check", ["bun test"]],
  ["ls | grep x && git status && git", []],
])("finds the steps of %j", (script, steps) => {
  expect(stepsIn(script)).toEqual(steps);
});

/** Shell scripts with `hunter` in places where a secret or a private name can be. */
test.each([
  ["vercel --token hunter-two deploy", []],
  ["git --no-pager push hunter-two", ["git push"]],
  ["gh hunter-two; aws hunter two; docker hunter-two psql", []],
  ["gh api hunter/two", ["gh api …"]],
  ["docker exec hunter-two psql", ["docker exec"]],
  ["psql hunter-two; ssh hunter-two", ["psql", "ssh"]],
  ["curl -u hunter-two https://example.com", []],
  ["HUNTER=hunter-two git push hunter-two", ["git push"]],
  [
    "sudo -u hunter-two git push; flock hunter git push",
    ["git push", "git push"],
  ],
  ["git commit -m 'it is hunter-two", ["git commit"]],
  ["make KEY=hunter-two hunter-two", ["make …"]],
  ["npm run hunter-build", ["npm run …"]],
  ["./hunter-two.sh && /opt/hunter/two", []],
  ["case $x in\n  hunter-two)\n    git push\n    ;;\nesac", ["git push"]],
  ["all=('hunter-two' hunter); git push", ["git push"]],
  ["hunter-two() { git push; }\nhunter-two", ["git push"]],
  ["git push $(hunter-two) `hunter-two`", ["git push"]],
  ["cat <<'END-OF'\nhunter; make\nEND-OF\ngit push", ["git push"]],
  ["cat <<\\EOF\nhunter; make\nEOF\ngit push", ["git push"]],
  ["cat <<EOF\r\nhunter; make\r\nEOF\r\ngit push\r\n", ["git push"]],
  ["cat <<A <<B\nmake\nA\nhunter; make\nB\ngit push", ["git push"]],
  ["cat <<< hunter-two\ngit push", ["git push"]],
])("does not give the private words of %j", (script, steps) => {
  expect(stepsIn(script)).toEqual(steps);
});

test("reads a very long script in a short time", () => {
  for (const part of ["a", "<<E ", "if ", "'\"", "\\", "${", "(", "a=("]) {
    const start = performance.now();
    stepsIn(part.repeat(200_000));
    expect(performance.now() - start).toBeLessThan(1000);
  }
});

test("finds the work that each of the three agents repeated", async () => {
  const deploy =
    "docker build . && docker push registry/app && kubectl apply -f x";
  const home = await homeWith("three", {
    ".claude/projects/a/one.jsonl": [
      claude("npm view effect"),
      "not JSON",
      claude(deploy, 3),
    ].join("\n"),
    ".codex/sessions/2026/03/two.jsonl": [
      codex({ cwd: "/work/c" }),
      codex({
        arguments: JSON.stringify({ command: ["bash", "-lc", deploy] }),
      }),
      codex({ arguments: JSON.stringify({ message: "docker build" }) }),
      codex({ arguments: JSON.stringify({ cmd: deploy }) }),
      codex({
        input: `await tools.exec({ cmd: "docker build \\"a b\\"\\ncd x" }); await tools.exec({ cmd: \`docker push \${quote(target)} && kubectl apply -f b\` });`,
      }),
    ].join("\n"),
  });
  await openCode(
    home,
    ["session_part", "session_v2"],
    [
      { command: deploy },
      { code: `await tools.shell({ command: '${deploy}' })` },
      { path: "a" },
    ],
  );

  expect(await find(home, {})).toEqual({
    repeated: [
      {
        steps: ["docker build", "docker push", "kubectl apply"],
        times: 6,
        sessions: 3,
        projects: 3,
        last: expect.stringMatching(/^2026-03-30T12:00:00/u),
      },
    ],
    commands: 8,
    unreadable: [],
  });
});

test("reads the older database of OpenCode", async () => {
  const home = await homeWith("older", {});
  await openCode(
    home,
    ["part", "session"],
    [
      { command: "git add . && git commit" },
      { command: "git add . && git commit" },
    ],
  );
  const db = new Database(join(home, ".local/share/opencode/opencode.db"));
  // No date is so late.
  db.run("INSERT INTO part SELECT session_id, 1e300, data FROM part");
  db.close();
  const { repeated } = await find(home, { minTimes: 2 });
  expect(repeated.map(({ steps }) => steps)).toEqual([
    ["git add", "git commit"],
  ]);
});

test("looks only at the days that it was asked for", async () => {
  const command = "git add . && git commit";
  const home = await homeWith("days", {
    ".claude/projects/a/new.jsonl": [
      claude(command, 1),
      claude(command, 6),
      claude(command, 8),
    ].join("\n"),
    ".claude/projects/a/old.jsonl": claude(command, 1),
  });
  await utimes(join(home, ".claude/projects/a/old.jsonl"), at(9), at(9));
  await openCode(home, ["part", "session"], [{ command }], 8);

  expect((await find(home, { days: 7, minTimes: 2 })).commands).toBe(2);
  expect((await find(home, { days: 7, minTimes: 3 })).repeated).toEqual([]);
  expect((await find(home, { minTimes: 4 })).repeated).toHaveLength(1);
});

test("gives the best series, and none that is much like it", async () => {
  const long =
    "git add . && git commit && git commit && git push && gh pr create";
  const home = await homeWith("alike", {
    ".claude/projects/a/one.jsonl": [
      ...Array.from({ length: 3 }, () => claude(long)),
      ...Array.from({ length: 4 }, () => claude("git add . ; git commit")),
      ...Array.from({ length: 3 }, () => claude("make build ; make check")),
    ].join("\n"),
  });
  const { repeated } = await find(home, { minTimes: 3 });
  expect(repeated.map(({ steps, times }) => [steps.join(), times])).toEqual([
    ["git add,git commit,git push,gh pr create", 3],
    ["make build,make check", 3],
  ]);
});

test("names the agents whose history it cannot read, and uses the rest", async () => {
  const home = await homeWith("broken", {
    ".claude/projects/a/one.jsonl": claude("git push"),
    // This looks like a session, but it is a folder.
    ".claude/projects/a/two.jsonl/three.txt": "",
    ".codex/sessions": "this is a file, and not a folder",
    ".local/share/opencode/opencode.db": "this is not a database, but text",
  });
  expect(await find(home, {})).toEqual({
    repeated: [],
    commands: 1,
    unreadable: ["Claude Code", "Codex", "OpenCode"],
  });
});

test("says so if the database of OpenCode has other tables", async () => {
  const home = await homeWith("tables", {});
  await openCode(home, ["calls", "sessions"], [{ command: "git push" }]);
  expect((await find(home, {})).unreadable).toEqual(["OpenCode"]);
});

test("counts a call once if another session has a copy of it", async () => {
  const session = [claude("git add . && git commit"), claude("git push")];
  const home = await homeWith("copies", {
    ".claude/projects/a/one.jsonl": session.join("\n"),
    ".claude/projects/a/two.jsonl": [...session, claude("make")].join("\n"),
  });
  expect((await find(home, {})).commands).toBe(3);
});

test("finds nothing on a computer without agents", async () => {
  expect(await find(await homeWith("empty", {}), {})).toEqual({
    repeated: [],
    commands: 0,
    unreadable: [],
  });
});
