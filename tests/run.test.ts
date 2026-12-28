// oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned
import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { addFor } from "./fixtures/add.ts";
import { asProgram, here, runAbility } from "./fixtures/run.ts";

const folder = mkdtempSync(join(tmpdir(), "suco-run-"));
const ADDRESS = "https://shop.example.com/webhook";
const around = {
  folder,
  env: {
    PATH: `${folder}:${process.env["PATH"] ?? ""}`,
    DISCORD_WEBHOOK_URL: ADDRESS,
  },
};
beforeAll(() => {
  addFor(folder, "messages");
  addFor(folder, "nix");
  // It shows its folder and its variables where the ability gives them back.
  writeFileSync(
    join(folder, "nix"),
    '#!/bin/sh\necho "error: $PWD $HOME $DISCORD_WEBHOOK_URL $(env | cut -d= -f1 | grep -v _ | sort | tr "\\n" " ")" >&2\nexit 1\n',
  );
  chmodSync(join(folder, "nix"), 0o755);
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

const input = (value: object) => ["--input", JSON.stringify(value)];
test.concurrent.each([
  ["a list", ["list", "discord"]],
  ["a contract", ["show", "send-discord-message"]],
  ["the variables", ["run", "find-nix-packages", ...input({ words: ["a"] })]],
  [
    "a refusal",
    ["run", "send-discord-message", ...input({ content: "Hello" })],
  ],
  ["a wrong input", ["run", "send-discord-message", ...input({ no: 1 })]],
  ["no JSON", ["run", "send-discord-message", "--input", "{"]],
  ["another ability", ["run", "gone"]],
  ["another command", ["gone"]],
])("%s is the same in this process and from the program", async (_, args) => {
  const answer = await here(args, around);
  expect(answer).toEqual(await asProgram(args, around));
  expect(`${answer.stdout}${answer.stderr}`).not.toBe("");
});

test("what an ability needs comes only from what the test gives", async () => {
  const cwd = process.cwd();
  process.env["DISCORD_WEBHOOK_URL"] = ADDRESS;
  try {
    const { output } = await runAbility(
      "send-discord-message",
      { content: "Hello" },
      { folder },
    );
    expect(output).toMatchObject({
      error: { _tag: "SecretMissing", isSet: false },
    });
  } finally {
    delete process.env["DISCORD_WEBHOOK_URL"];
  }
  expect(process.cwd()).toBe(cwd);
});

test.each([
  ["an answer with a wrong exit code", 1, "{}", ""],
  ["an answer in place of an error", 1, "", "{}"],
  ["an answer on stderr", 0, "", "{}"],
  ["something beside the answer", 0, "{}", "a secret"],
])("a test finds %s", async (_, exitCode, stdout, stderr) => {
  const suco = () => Promise.resolve({ exitCode, stdout, stderr });
  await expect(runAbility("any", {}, { folder }, suco)).rejects.toThrow();
});

test("two runs at the same time can have a link as their folder", async () => {
  // On macOS, the folder for temporary files is one.
  const link = join(folder, "link");
  symlinkSync(folder, link);
  const list = () => here(["list", "discord"], { ...around, folder: link });
  const [first, second] = await Promise.all([list(), list()]);
  expect(first).toEqual(second);
  expect(first).toMatchObject({ exitCode: 0, stderr: "" });
});

test("a request of a test goes to its own server, and never through a proxy", async () => {
  using server = Bun.serve({ port: 0, fetch: () => new Response("Hello") });
  process.env["HTTP_PROXY"] = "http://127.0.0.1:1";
  try {
    const answer = await HttpClient.get(server.url).pipe(
      Effect.flatMap(({ text }) => text),
      Effect.provide(FetchHttpClient.layer),
      Effect.runPromise,
    );
    expect(answer).toBe("Hello");
  } finally {
    delete process.env["HTTP_PROXY"];
  }
});

test("a run fails if one of the abilities does not load", async () => {
  const broken = mkdtempSync(join(folder, "broken-"));
  addFor(broken, "messages");
  writeFileSync(
    join(broken, ".agents/abilities/send-ntfy-message/run.ts"),
    "export const none = 1;",
  );
  await expect(
    runAbility("send-discord-message", { content: "a" }, { folder: broken }),
  ).rejects.toThrow("must export one ability");
});
