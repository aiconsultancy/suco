import { expect } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Effect, Schema } from "effect";
import {
  contract,
  HELLO,
  implementation,
  sayHello,
  scenarioHere,
} from "./fixtures/own-abilities.ts";

const PROVIDERS = resolve(import.meta.dir, "../../../providers");

const good = {
  ...sayHello,
  // It uses an ability of Suco, and one from the folder next to it.
  "greet-host/contract.ts": contract(
    "GreetHost",
    "greet-host",
    "errors: [PingUnavailable], uses: [PingHost, SayHello],",
    `import { PingHost, PingUnavailable } from "suco/hosts";
     import { SayHello } from "../say-hello/contract.ts";`,
  ),
  "greet-host/run.ts": implementation(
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
  "bad-syntax/run.ts": "export const = 1;",
  "no-ability/run.ts": "export const answer = 42;",
  "npm-package/run.ts": 'import isOdd from "is-odd"; isOdd(3);',
  "not-ours/run.ts": `import { Effect, Layer } from "effect";
    export const Fake = { contract: null, layer: Layer.empty, bound: Effect.void };`,
  "a-file": "Not a folder.",
  "other-name/contract.ts": contract("Other", "another-name"),
  "other-name/run.ts": implementation("Other", HELLO),
  "write-file/contract.ts": contract("Fake", "write-file"),
  "write-file/run.ts": implementation("Fake", HELLO),
  "cannot-start/contract.ts": contract("Dies", "cannot-start"),
  "cannot-start/run.ts": implementation("Dies", 'Effect.die("no luck")'),
  "needs-it/contract.ts": contract(
    "Needs",
    "needs-it",
    "uses: [Dies],",
    'import { Dies } from "../cannot-start/contract.ts";',
  ),
  "needs-it/run.ts": implementation(
    "Needs",
    "Dies.pipe(Effect.map((dies) => dies))",
    'import { Dies } from "../cannot-start/contract.ts";',
  ),
};

const Listed = Schema.fromJsonString(
  Schema.Struct({ name: Schema.String }).pipe(Schema.Array),
);

scenarioHere(
  "an ability in the user's folder works like one of Suco",
  (suco) =>
    Effect.gen(function* () {
      const input = '{"subject":"127.0.0.1"}';
      const run = yield* suco("run", "greet-host", "--input", input);
      expect(run).toMatchObject({ stderr: "", exitCode: 0 });
      expect(run.stdout).toContain('"Hello 127.0.0.1"');
      expect((yield* suco("show", "greet-host")).stdout).toContain(
        '"ping-host"',
      );
    }),
  good,
);

scenarioHere(
  "an ability with the names from before Suco 0.7.0 works, with a warning",
  (suco) =>
    Effect.gen(function* () {
      const run = yield* suco("run", "say-old", "--input", '{"subject":"you"}');
      expect(run).toMatchObject({ exitCode: 0 });
      expect(run.stdout).toContain('"Hello you"');
      expect(run.stderr).toMatch(/say-old, rename live\.ts to run\.ts/u);
    }),
  {
    "say-old/contract.ts": contract("SayOld", "say-old"),
    "say-old/live.ts": implementation("SayOld", HELLO).replace(
      ".implement(",
      ".live(",
    ),
  },
);

scenarioHere(
  "a folder that does not work is left out, and the others work",
  (suco) =>
    Effect.gen(function* () {
      const result = yield* suco("list", "made", "for", "a", "test");
      const { stdout, stderr, exitCode } = result;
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
        "needs-it": "which is not available",
      };
      for (const [name, reason] of Object.entries(reasons)) {
        expect(stderr).toMatch(
          new RegExp(`${name} is left out[^\\n]*${reason}`, "u"),
        );
      }
      expect((yield* suco("show", "write-file")).stdout).toContain(
        '"contents"',
      );
    }),
  { ...good, ...bad },
);

const providers = [...new Bun.Glob("*/index.ts").scanSync(PROVIDERS)].map(
  (path) => path.split("/")[0],
);
const imports = ["commands", ...providers]
  .map((name) => `import "suco/${name}";`)
  .join("\n");

scenarioHere(
  "each provider of Suco can be used in a folder",
  (suco) =>
    Effect.gen(function* () {
      const expected = ["files", "history", "hosts", "workshop"];
      expect(providers).toEqual(expect.arrayContaining(expected));
      expect(yield* suco("list", "say-hello")).toMatchObject({
        stdout: expect.stringContaining("say-hello"),
        stderr: "",
        exitCode: 0,
      });
    }),
  { ...good, "say-hello/run.ts": imports + good["say-hello/run.ts"] },
);

scenarioHere(
  "suco says that it cannot read the folder of the user's abilities",
  (suco, home, _start, sucoIn) =>
    Effect.gen(function* () {
      const folder = `${home}/.agents/abilities`;
      // Something else can have the name of that folder.
      const project = `${home}/project`;
      mkdirSync(`${project}/.git`, { recursive: true });
      writeFileSync(`${project}/.agents`, "");
      expect(yield* sucoIn(project, "list")).toMatchObject({ stderr: "" });

      chmodSync(folder, 0o000);
      const { stderr, exitCode } = yield* suco("list");
      chmodSync(folder, 0o755);
      expect(exitCode).toBe(0);
      expect(stderr).toContain(`cannot read the abilities in ${folder}`);
    }),
  sayHello,
);
