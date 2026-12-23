import { fileURLToPath } from "node:url";
import { Effect, Schema } from "effect";

const pathOf = (file: string) =>
  fileURLToPath(new URL(`../${file}`, import.meta.url));

const Header = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
});

/** The part of OpenCode's plugin context that this uses. */
interface Context {
  readonly mcp: {
    readonly transform: (
      change: (editor: {
        readonly set: (name: string, server: object) => void;
      }) => void,
    ) => Promise<unknown>;
  };
  readonly skill: {
    readonly transform: (
      change: (editor: { readonly add: (skill: object) => void }) => void,
    ) => Promise<unknown>;
  };
}

/** The MCP server, and the skill that says when to use it. */
const setup = Effect.fn("setup")(function* ({ mcp, skill }: Context) {
  yield* Effect.promise(() =>
    mcp.transform((editor) => {
      editor.set("suco", {
        type: "local",
        // Bun reads settings from the folder that it starts in, which is the
        // user's project. A project must not run code in Suco or change it.
        command: [
          "bun",
          "--no-install",
          "--no-env-file",
          `--config=${pathOf("bunfig.toml")}`,
          `--tsconfig-override=${pathOf("tsconfig.json")}`,
          pathOf("src/main.ts"),
          "mcp",
        ],
      });
    }),
  );

  const path = pathOf("skills/suco/SKILL.md");
  const text = yield* Effect.promise(() => Bun.file(path).text());
  const [, header = "", content = ""] =
    /^---\r?\n(.*?)\n---\r?\n(.*)$/su.exec(text) ?? [];
  const { name, description } = yield* Schema.decodeUnknownEffect(Header)(
    Bun.YAML.parse(header),
  );
  yield* Effect.promise(() =>
    skill.transform((editor) => {
      editor.add({
        id: name,
        name,
        description,
        autoinvoke: true,
        path,
        content,
      });
    }),
  );
});

export default {
  id: "suco",
  setup: (context: Context) => Effect.runPromise(setup(context)),
};
