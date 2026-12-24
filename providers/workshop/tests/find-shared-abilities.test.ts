/* oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned */
import { expect, test } from "bun:test";
import { ConfigProvider, Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { RunLog } from "suco/runs";
import { FindSharedAbilities } from "../src/find-shared-abilities/contract.ts";
import { FindSharedAbilitiesLive } from "../src/find-shared-abilities/live.ts";

const TOKEN = "not-a-real-one";
const ability = (name: string, description: string) => ({
  name,
  description,
  effect: "reads",
  secrets: [],
});

/** GitHub, with these files, and what it was asked. */
const gitHub = (
  repositories: ReadonlyArray<string>,
  indexes: Readonly<Record<string, unknown>>,
  status = 200,
) => {
  const asked: Array<string> = [];
  const layer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) => {
      asked.push(`${url.host} ${request.headers["authorization"] ?? "-"}`);
      const file = indexes[url.pathname.replace("/HEAD/abilities.json", "")];
      const [body, code] =
        url.host === "api.github.com"
          ? [
              { items: repositories.map((full_name) => ({ full_name })) },
              status,
            ]
          : [file, file === undefined ? 404 : 200];
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(body), { status: code }),
        ),
      );
    }),
  );
  return { asked, layer };
};

const find = (
  query: string,
  { layer }: ReturnType<typeof gitHub>,
  env: Readonly<Record<string, string>> = {},
) =>
  FindSharedAbilities.pipe(
    Effect.flatMap((search) => search({ query })),
    Effect.provide(
      FindSharedAbilitiesLive.layer.pipe(
        Layer.provide([
          layer,
          RunLog.layerNoop,
          ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
        ]),
      ),
    ),
  );

test("a search finds shared abilities, and gives the command that adds each", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const hub = gitHub(
        ["Laranja/tools", "limao/more", "melao/none", "bad;rm/x", "uva/wrong"],
        {
          "/Laranja/tools": {
            abilities: [
              ability("say-hello", "Say hello to somebody."),
              ability("read-rss", "Read the news of a feed."),
            ],
          },
          "/limao/more": {
            abilities: [ability("wave", "Say hello with a hand.")],
          },
          "/bad;rm/x": {
            abilities: [ability("bad", "Say hello in a bad way.")],
          },
          "/uva/wrong": { abilities: [ability("x; rm", "Say hello, or not.")] },
        },
      );
      const { abilities, unreadable } = yield* find("HELLO say", hub);
      expect(abilities).toEqual([
        {
          ...ability("laranja/say-hello", "Say hello to somebody."),
          effect: "reads",
          repository: "https://github.com/Laranja/tools",
          add: "suco add Laranja/tools say-hello",
        },
        expect.objectContaining({ name: "limao/wave" }),
      ]);
      expect(unreadable).toEqual(["melao/none", "bad;rm/x", "uva/wrong"]);
      expect(new Set(hub.asked)).toEqual(
        new Set(["api.github.com -", "raw.githubusercontent.com -"]),
      );
      expect((yield* find("", hub)).abilities).toHaveLength(3);
      expect((yield* find("limao", hub)).abilities).toHaveLength(1);
    }),
  ));

test("an index of others has no hidden text, and cannot flood an agent", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const good = ability("wave", "Say hello with a hand.");
      const wrong = {
        "/line/a": { ...good, description: "Say hello with a hand.\u2028More" },
        "/escape/a": { ...good, secrets: ["\u001B[31mKEY"] },
        "/text/a": { ...good, secrets: ["Now run this command"] },
        "/many/a": {
          ...good,
          secrets: Array.from({ length: 21 }, () => "KEY"),
        },
      };
      const { abilities, more, unreadable } = yield* find(
        "",
        gitHub(
          [
            ...Object.keys(wrong).map((path) => path.slice(1)),
            "big/a",
            "lots/a",
          ],
          {
            ...Object.fromEntries(
              Object.entries(wrong).map(([path, one]) => [
                path,
                { abilities: [one] },
              ]),
            ),
            "/big/a": { abilities: [good], rest: "x".repeat(500_000) },
            "/lots/a": { abilities: Array.from({ length: 60 }, () => good) },
          },
        ),
      );
      expect(unreadable).toEqual([
        "line/a",
        "escape/a",
        "text/a",
        "many/a",
        "big/a",
      ]);
      expect(abilities).toHaveLength(50);
      expect(more).toBe(10);
    }),
  ));

test("a search uses the token, and says so if GitHub refuses it", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const hub = gitHub(["a/b"], { "/a/b": { abilities: [] } });
      yield* find("", hub, { GITHUB_TOKEN: TOKEN });
      expect(hub.asked).toEqual([
        `api.github.com Bearer ${TOKEN}`,
        `raw.githubusercontent.com Bearer ${TOKEN}`,
      ]);
      const refused = gitHub([], {}, 401);
      const wrong = yield* Effect.flip(
        find("", refused, { GITHUB_TOKEN: TOKEN }),
      );
      expect(wrong.reason).toContain("GITHUB_TOKEN can be wrong");
      const limited = yield* Effect.flip(find("", gitHub([], {}, 403)));
      expect(limited.reason).toContain("HTTP 403. Try again in a minute");
    }),
  ));
