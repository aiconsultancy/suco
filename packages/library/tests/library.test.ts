import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Effect, Schema } from "effect";
import {
  contract,
  HELLO,
  live,
  sayHello,
  withAbilities,
} from "./fixtures/own-abilities.ts";

const PROVIDERS = fileURLToPath(new URL("../../../providers", import.meta.url));

const good = {
  "say-hello/contract.ts": contract("SayHello", "say-hello"),
  "say-hello/live.ts": live("SayHello", HELLO),
  // It uses an ability of Suco, and one from the folder next to it.
  "greet-host/contract.ts": contract(
    "GreetHost",
    "greet-host",
    "errors: [PingUnavailable], uses: [PingHost, SayHello],",
    `import { PingHost, PingUnavailable } from "suco/hosts";
     import { SayHello } from "../say-hello/contract.ts";`,
  ),
  "greet-host/live.ts": live(
    "GreetHost",
    `Effect.gen(function* () {
      const pingHost = yield* PingHost;
      const sayHello = yield* SayHello;
      return ({ subject }) =>
        pingHost({ host: subject }).pipe(
          Effect.flatMap(({ host }) => sayHello({ subject: host })),
        );
    })`,
    `import { PingHost } from "suco/hosts";
     import { SayHello } from "../say-hello/contract.ts";`,
  ),
};

const bad = {
  "bad-syntax/live.ts": "export const = 1;",
  "no-ability/live.ts": "export const answer = 42;",
  "npm-package/live.ts": 'import isOdd from "is-odd"; isOdd(3);',
  "not-ours/live.ts": `import { Effect, Layer } from "effect";
    export const Fake = { contract: null, layer: Layer.empty, bound: Effect.void };`,
  "a-file": "Not a folder.",
  "other-name/contract.ts": contract("Other", "another-name"),
  "other-name/live.ts": live("Other", HELLO),
  "write-file/contract.ts": contract("Fake", "write-file"),
  "write-file/live.ts": live("Fake", HELLO),
  "cannot-start/contract.ts": contract("Dies", "cannot-start"),
  "cannot-start/live.ts": live("Dies", 'Effect.die("no luck")'),
  "needs-it/contract.ts": contract(
    "Needs",
    "needs-it",
    "uses: [Dies],",
    'import { Dies } from "../cannot-start/contract.ts";',
  ),
  "needs-it/live.ts": live(
    "Needs",
    "Dies.pipe(Effect.map((dies) => dies))",
    'import { Dies } from "../cannot-start/contract.ts";',
  ),
};

const Listed = Schema.fromJsonString(
  Schema.Struct({ name: Schema.String }).pipe(Schema.Array),
);

test(
  "an ability in the user's folder works like one of Suco",
  () =>
    withAbilities(good, (suco) =>
      Effect.gen(function* () {
        const run = suco(
          "run",
          "greet-host",
          "--input",
          '{"subject":"127.0.0.1"}',
        );
        expect(run).toMatchObject({ stderr: "", exitCode: 0 });
        expect(run.stdout).toContain('"Hello 127.0.0.1"');
        expect(suco("show", "greet-host").stdout).toContain('"ping-host"');
      }),
    ),
  30_000,
);

test(
  "a folder that does not work is left out, and the others work",
  () =>
    withAbilities({ ...good, ...bad }, (suco) =>
      Effect.gen(function* () {
        const { stdout, stderr, exitCode } = suco(
          "list",
          "made",
          "for",
          "a",
          "test",
        );
        expect(exitCode).toBe(0);
        expect(stderr).not.toContain("a-file");
        const listed = yield* Schema.decodeEffect(Listed)(stdout);
        expect(listed.map(({ name }) => name)).toEqual([
          "say-hello",
          "greet-host",
        ]);
        const reasons = {
          "bad-syntax": "Expected identifier",
          "no-ability": "must export one ability",
          "npm-package": "cannot import the package is-odd",
          "not-ours": "must export one ability",
          "other-name": "another-name",
          "write-file": "Another ability has this name",
          "cannot-start": "no luck",
          "needs-it": "uses an ability that is not available",
        };
        for (const [name, reason] of Object.entries(reasons)) {
          expect(stderr).toMatch(
            new RegExp(`${name} is left out[^\\n]*${reason}`, "u"),
          );
        }
        expect(suco("show", "write-file").stdout).toContain('"overwrite"');
      }),
    ),
  30_000,
);

test("each provider of Suco can be used in a folder", () => {
  const names = [...new Bun.Glob("*/index.ts").scanSync(PROVIDERS)].map(
    (path) => path.split("/")[0],
  );
  const text = names.map((name) => `import "suco/${name}";`).join("");
  return withAbilities(
    { ...good, "say-hello/live.ts": `${text}${good["say-hello/live.ts"]}` },
    (suco) =>
      Effect.sync(() => {
        expect(names).toEqual(
          expect.arrayContaining([
            "files",
            "history",
            "hosts",
            "linear",
            "workshop",
          ]),
        );
        expect(suco("list", "say-hello")).toMatchObject({
          stdout: expect.stringContaining("say-hello"),
          stderr: "",
          exitCode: 0,
        });
      }),
  );
}, 30_000);

test(
  "suco says that it cannot read the folder of the user's abilities",
  () =>
    withAbilities(sayHello, (suco, home, _start, sucoIn) =>
      Effect.sync(() => {
        const folder = `${home}/.agents/abilities`;
        // Something else can have the name of that folder.
        const project = `${home}/project`;
        mkdirSync(`${project}/.git`, { recursive: true });
        writeFileSync(`${project}/.agents`, "");
        expect(sucoIn(project, "list")).toMatchObject({ stderr: "" });

        chmodSync(folder, 0o000);
        const { stderr, exitCode } = suco("list");
        chmodSync(folder, 0o755);
        expect(exitCode).toBe(0);
        expect(stderr).toContain(`cannot read the abilities in ${folder}`);
      }),
    ),
  30_000,
);
