/* oxlint-disable effecttsgo/unstable-api-usage -- AGENTS.md asks for effect/http, and the Effect version is pinned */
import { expect, test } from "bun:test";
import { ConfigProvider, Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { RunLog } from "suco/runs";
import { FindSharedAbilities } from "../src/find-shared-abilities/contract.ts";
import { FindSharedAbilitiesImplementation } from "../src/find-shared-abilities/run.ts";

const TOKEN = "not-a-real-one";
const ability = (name: string, description: string) => ({
  name,
  description,
  effect: "reads",
  secrets: [],
});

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
      FindSharedAbilitiesImplementation.layer.pipe(
        Layer.provide([
          layer,
          RunLog.layerNoop,
          ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
        ]),
      ),
    ),
  );

test("search filters shared abilities, sends GITHUB_TOKEN, and reports HTTP errors", () =>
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

      const authHub = gitHub(["a/b"], { "/a/b": { abilities: [] } });
      yield* find("", authHub, { GITHUB_TOKEN: TOKEN });
      expect(authHub.asked).toEqual([
        `api.github.com Bearer ${TOKEN}`,
        `raw.githubusercontent.com Bearer ${TOKEN}`,
      ]);
      expect(
        (yield* Effect.flip(
          find("", gitHub([], {}, 401), { GITHUB_TOKEN: TOKEN }),
        )).reason,
      ).toContain("GITHUB_TOKEN can be wrong");
      expect(
        (yield* Effect.flip(find("", gitHub([], {}, 403)))).reason,
      ).toContain("HTTP 403. Try again in a minute");
    }),
  ));

test("untrusted indexes reject hidden/control text, huge payloads, and cap results at 50", () =>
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
          [...Object.keys(wrong).map((p) => p.slice(1)), "big/a", "lots/a"],
          {
            ...Object.fromEntries(
              Object.entries(wrong).map(([p, one]) => [
                p,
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
