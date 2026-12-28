import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as BunServices from "@effect/platform-bun/BunServices";
import { Effect, Fiber, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { RunLog } from "suco/runs";
import { AddPullRequestEvidence } from "../abilities/github/add-pull-request-evidence/contract.ts";
import { AddPullRequestEvidenceImplementation } from "../abilities/github/add-pull-request-evidence/run.ts";
import { addFor } from "./fixtures/add.ts";
import { asProgram, here, runAbility } from "./fixtures/run.ts";

const MAIN = fileURLToPath(
  new URL("../packages/cli/src/main.ts", import.meta.url),
);
const EVIDENCE = "add-pull-request-evidence";
const SHA = "1a2b3c4d5e6f78901234567890abcdef12345678";
const URL_OF_PULL = "https://github.com/acme/web/pull/42";
const ASSETS = "https://github.com/user-attachments/assets/";

/**
 * Its texts are those of the real gh 2.108.0, with a false GitHub. As before 2.103, it looks for the pictures
 * of a text only in the folder where it runs, and puts one that the text does not have at the end.
 */
const GH = `#!${process.execPath}
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
const dir = process.env.FAKES;
const [group, verb, ...args] = process.argv.slice(2);
const state = JSON.parse(readFileSync(dir + "/state", "utf8"));
const save = () => writeFileSync(dir + "/state", JSON.stringify(state));
const fail = (text) => { console.error(text); process.exit(1); };
const all = (name) => args.filter((arg) => arg.startsWith(name + "=")).map((arg) => arg.slice(name.length + 1));
appendFileSync(dir + "/calls", group + " " + verb + "\\n");
if (process.env.GH_HOST !== "github.com") fail("Wrong host");
if (group === "api") {
  if (verb !== "repos/acme/web/pulls/42") fail("gh: Not Found (HTTP 404)");
  if (state.edited && state.lookFails) fail("gh: Service Unavailable (HTTP 503)");
  console.log(JSON.stringify({ html_url: "${URL_OF_PULL}", body: state.body, head: { sha: "${SHA}" }, base: { repo: { private: state.private ?? false } } }));
  process.exit(0);
}
if (args[0] !== "42" || all("--repo")[0] !== "acme/web") fail("Wrong pull request");
let text = readFileSync(all("--body-file")[0], "utf8");
const files = all("--attach");
if (state.old && files.length > 0) fail("unknown flag: --attach\\n\\nUsage:  gh pr edit [<number> | <url> | <branch>] [flags]");
for (const file of files) {
  if (statSync(file).size === 0) fail(file + " is empty");
  if (extname(file) !== ".png") fail(file + " is not a supported file type (supported: png, jpg)");
}
let problem = "";
for (const [index, file] of files.entries()) {
  if (state.failsAt === index) {
    problem = "failed to upload " + file + ": HTTP 502: Server Error (https://uploads.github.com/user-attachments/assets?name=" + basename(file) + ")";
    break;
  }
  state.uploads = [...(state.uploads ?? []), readFileSync(file, "utf8")];
  const link = "](./" + basename(file) + ")";
  const isInText = text.includes(link) && resolve(basename(file)) === resolve(file);
  const address = "](${ASSETS}" + state.uploads.length + ")";
  text = isInText ? text.replaceAll(link, address) : text + "\\n\\n![" + basename(file) + address;
}
state.edited = true;
if (state.failsAt === 0) { save(); fail(problem + "\\nthe pull request was not changed"); }
if (!state.isLost) state.body = text;
save();
if (state.dies) process.kill(process.pid, "SIGKILL");
if (state.waits) await Bun.sleep(60_000);
if (state.error) fail(state.error);
console.log("${URL_OF_PULL}");
if (problem) fail(problem);
`;

let home = "";
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "suco-evidence-"));
  addFor(home, "github");
  writeFileSync(join(home, "gh"), GH, { mode: 0o700 });
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

const State = Schema.fromJsonString(
  Schema.Struct({
    body: Schema.NullOr(Schema.String),
    uploads: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed([])),
    ),
  }),
);
const file = (name: string, text: string) => {
  writeFileSync(join(home, name), text);
  return join(home, name);
};
const github = (state: object) => file("state", JSON.stringify(state));
const now = () =>
  Schema.decodeSync(State)(readFileSync(join(home, "state"), "utf8"));
const calls = () => readFileSync(join(home, "calls"), "utf8");
beforeEach(() => {
  github({ body: "Summary" });
  file("calls", "");
  file("one.png", "1");
  file("my two.png", "2");
});

const ONE = { title: "The export", file: "one.png" };
const TWO = { title: "The [new] list", file: "my two.png" };
const REPORT = {
  title: "The report",
  markdown: "- Before: 1\n\n````diff\n```\n+4\n````",
};
const inputOf = (items: ReadonlyArray<object>, commit = "1A2B3C4") => ({
  repository: "acme/web",
  number: 42,
  commit,
  items,
});
const run = async (
  items: ReadonlyArray<object>,
  commit = "1A2B3C4",
  suco = here,
) =>
  (
    await runAbility(
      EVIDENCE,
      inputOf(items, commit),
      { folder: home, env: { PATH: home, FAKES: home } },
      suco,
    )
  ).output;
const Json = Schema.fromJsonString(Schema.Json);
/** A probe can be a pipe or a device, so it needs a child that the timeout can stop. */
const runBounded = (items: ReadonlyArray<object>) => {
  const { exitCode, stdout, stderr } = Bun.spawnSync(
    [
      process.execPath,
      MAIN,
      "run",
      EVIDENCE,
      "--input",
      JSON.stringify(inputOf(items)),
    ],
    {
      cwd: home,
      env: { PATH: home, HOME: home, SUCO_DATA: "memory", FAKES: home },
      timeout: 5000,
    },
  );
  return Schema.decodeSync(Json)(String(exitCode === 0 ? stdout : stderr));
};
const failure = (_tag: string, ...parts: ReadonlyArray<string>) => ({
  error: {
    _tag,
    reason: expect.stringMatching(new RegExp(parts.join(".*"), "su")),
  },
});

test("the evidence comes below the text, and the text stays as it is", async () => {
  // Somebody writes about the marks, but this is no section.
  const text =
    "Summary\r\n\r\n```md\r\n<!-- suco-evidence -->\r\n<!-- /suco-evidence -->\r\n```\r\n";
  github({ body: text });
  expect(await run([ONE, REPORT, TWO], "1A2B3C4", asProgram)).toEqual({
    url: URL_OF_PULL,
    isPublic: true,
    changed: true,
  });
  const { body, uploads } = now();
  expect(uploads).toEqual(["1", "2"]);
  expect(body).toStartWith(`${text}\n\n<!-- suco-evidence `);
  expect(body).toContain(
    `-->\n## Evidence\n\nCommit: ${SHA}\n\n### The export`,
  );
  expect(body).toContain(REPORT.markdown);
  expect(body).toContain(`![The \\[new\\] list](${ASSETS}2)\n\n<!-- /suco-`);
  // What the files are called here is not for others.
  expect(body).not.toContain("my two");
});

test("the same evidence again changes nothing, also if the website changed the line ends", async () => {
  github({ body: null, private: true });
  expect(await run([ONE])).toMatchObject({ isPublic: false, changed: true });
  github({ body: now().body?.replaceAll("\n", "\r\n") });
  file("calls", "");
  expect(await run([ONE], SHA)).toMatchObject({ changed: false });
  expect(calls()).toBe("api repos/acme/web/pulls/42\n");
});

test("other evidence comes in the place of the old one", async () => {
  await run([ONE]);
  github({ body: `${now().body ?? ""}\r\nBelow $& it` });
  file("one.png", "another picture");
  expect(await run([ONE])).toMatchObject({ changed: true });
  expect(now().uploads).toEqual(["another picture"]);
  await run([{ title: "Costs", markdown: "It is $1 and $& now" }]);
  const { body } = now();
  expect(body).toStartWith("Summary\n\n<!-- suco-evidence ");
  expect(body).toEndWith(" -->\r\nBelow $& it");
  expect(body).toContain("It is $1 and $& now");
  expect(body?.match(/## Evidence/gu)).toHaveLength(1);
  // Somebody changed it by hand, so it is not the same.
  github({ body: body?.replace("$1", "$2") });
  expect(
    await run([{ title: "Costs", markdown: "It is $1 and $& now" }]),
  ).toMatchObject({ changed: true });
});

test("an address that somebody changed is not the same evidence", async () => {
  const items = [{ ...ONE, markdown: "See [this](https://example.com/a)" }];
  await run(items);
  const body = now().body ?? "";
  for (const [ours, other] of [
    ["https://example.com/a", "https://example.com/b"],
    [`${ASSETS}1`, "https://example.com/1.png"],
  ] as const) {
    github({ body });
    expect(await run(items)).toMatchObject({ changed: false });
    github({ body: body.replace(ours, other) });
    expect(await run(items)).toMatchObject({ changed: true });
  }
});

test("a picture of somebody else with a name like ours stays as it is", async () => {
  const theirs = "![Theirs](./1.png)";
  github({ body: theirs });
  const report = { title: "The report", markdown: theirs };
  expect(await run([ONE, report])).toMatchObject({ changed: true });
  const { body } = now();
  expect(body).toStartWith(`${theirs}\n\n<!-- suco-evidence`);
  expect(body).toContain(`### The report\n\n${theirs}\n`);
  expect(body).toContain(`![The export](${ASSETS}1)`);
});

test("a text between two sections is not lost", async () => {
  await run([ONE]);
  const body = `${now().body ?? ""}\n\nOf a person\n\n${now().body ?? ""}`;
  github({ body });
  for (const items of [[ONE], [REPORT]]) {
    expect(await run(items)).toMatchObject(
      failure("GithubFailed", "marks of Suco"),
    );
  }
  expect(now().body).toBe(body);
});

test("only a file of at most 10 MB is read, or a link to one", async () => {
  Bun.spawnSync(["/usr/bin/mkfifo", join(home, "pipe.png")]);
  truncateSync(file("large.png", "x"), 10 * 1024 * 1024 + 1);
  for (const name of ["pipe.png", "/dev/zero", "large.png"]) {
    expect(runBounded([ONE, { title: "The list", file: name }])).toMatchObject(
      failure("GithubFailed", "Item 2, The list: ", name, "at most 10 MB"),
    );
  }
  symlinkSync(join(home, "one.png"), join(home, "link.png"));
  expect(await run([{ ...ONE, file: "link.png" }])).toMatchObject({
    changed: true,
  });
});

test("if a picture does not come through, the answer names it, and the same call repairs it", async () => {
  github({ body: "Summary", failsAt: 1 });
  expect(await run([ONE, TWO])).toMatchObject(
    failure("GithubUncertain", "not complete", "failed to upload my two.png"),
  );
  expect(now().body).toContain("-2.png)");
  github({ body: now().body });
  expect(await run([ONE, TWO])).toMatchObject({ changed: true });
  expect(now().body?.match(/!\[.*?\]\(https:/gu)).toHaveLength(2);
  expect(now().body).not.toContain("](./");
});

const GATEWAY =
  'non-200 OK status code: 502 Bad Gateway body: "{\\"message\\":\\"Bad Gateway\\"}"';
test.each([
  [{ error: GATEWAY }, { changed: true }],
  [
    { error: GATEWAY, isLost: true },
    failure("GithubUncertain", "as it was before", "502 Bad Gateway"),
  ],
  [
    { dies: true, isLost: true },
    failure("GithubUncertain", "as it was before", "Stopped by SIGKILL"),
  ],
  [
    { lookFails: true },
    failure("GithubUncertain", "could not look", "HTTP 503"),
  ],
  [{ old: true }, failure("GithubFailed", "unknown flag: --attach")],
  [{ failsAt: 0 }, failure("GithubFailed", "one.png", "was not changed")],
])("after %j, the answer is what is on GitHub now", async (state, answer) => {
  github({ body: "Summary", ...state });
  expect(await run([ONE])).toMatchObject(answer);
});

const MARK = `<!-- /suco-evidence ${"0".repeat(64)} -->`;
const log = (markdown: string) => ({ title: "Log", markdown });
test.each([
  { what: "an open block", items: [ONE, log("```\nx")], reason: "in: Log" },
  { what: "an open comment", items: [log("<!-- x")], reason: "in: Log" },
  { what: "a mark", items: [log(MARK)], reason: "marks of Suco" },
  { what: "no file", items: [{ ...ONE, file: "no.png" }], reason: "no.png" },
  { what: "an open text", body: "```sh\nls", reason: "text above" },
  { what: "one mark in the text", body: MARK, reason: "marks of Suco" },
  { what: "a long text", body: "a".repeat(65_200), reason: "65536" },
  { what: "another commit", commit: "deadbee", reason: `is ${SHA}, and not` },
])("$what is refused, and nothing is sent", async (given) => {
  github({ body: given.body ?? "Summary" });
  expect(await run(given.items ?? [ONE], given.commit ?? SHA)).toMatchObject(
    failure("GithubFailed", given.reason),
  );
  expect(calls()).not.toContain("pr edit");
});

test("what gh refuses has the name of the file, and an item needs something to show", async () => {
  file("empty $&.png", "");
  file("notes.txt", "x");
  for (const [name, reason] of [
    ["empty $&.png", String.raw`^empty \$&\.png is empty`],
    ["notes.txt", "^notes.txt is not a supported file type"],
  ] as const) {
    expect(await run([{ ...ONE, file: name }])).toMatchObject(
      failure("GithubFailed", reason),
    );
  }
  // `make-review-card` gives no file if there is no difference.
  for (const item of [{ title: "x" }, { title: "x", file: null }]) {
    expect(await run([item])).toMatchObject({ _tag: "InvalidAbilityInput" });
  }
  expect(now()).toEqual({ body: "Summary", uploads: [] });
});

test.each([
  { isLost: false, answer: "changed" },
  { isLost: true, answer: "The text is as it was before. gh said: No answer" },
])("after 300 seconds, it looks if it happened: $answer", async (given) => {
  github({ body: "Summary", waits: true, isLost: given.isLost });
  const before = process.env["PATH"];
  const beforeFakes = process.env["FAKES"];
  process.env["PATH"] = `${home}:${before ?? ""}`;
  process.env["FAKES"] = home;
  return Effect.gen(function* () {
    const add = yield* AddPullRequestEvidence;
    const fiber = yield* add({
      repository: "acme/web",
      number: 42,
      commit: SHA,
      items: [{ title: "The export", file: join(home, "one.png") }],
    }).pipe(
      Effect.match({
        onSuccess: ({ changed }) => (changed ? "changed" : "the same"),
        onFailure: ({ message, ...error }) =>
          "reason" in error ? error.reason : message,
      }),
      Effect.forkChild,
    );
    yield* Effect.promise(() => Bun.sleep(20)).pipe(
      Effect.repeat({ until: () => now().uploads.length > 0 }),
    );
    yield* TestClock.adjust("300 seconds");
    expect(yield* Fiber.join(fiber)).toStartWith(given.answer);
  }).pipe(
    Effect.provide(
      AddPullRequestEvidenceImplementation.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            BunServices.layer,
            RunLog.layerNoop,
            TestClock.layer(),
          ),
        ),
      ),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        process.env["PATH"] = before;
        if (beforeFakes === undefined) {
          delete process.env["FAKES"];
        } else {
          process.env["FAKES"] = beforeFakes;
        }
      }),
    ),
    Effect.runPromise,
  );
});
