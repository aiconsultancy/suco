import { Effect, Path } from "effect";
import { SecretNotRead } from "suco";
import { makeReadFrom } from "../../client/index.ts";
import { ReadFnoxSecret } from "./contract.ts";

const FNOX = { command: "fnox", page: "https://fnox.jdx.dev" };

const ADDRESS = /^fnox:\/\/(?:([^#]+)#)?([A-Za-z_][A-Za-z0-9_]*)$/u;

export const ReadFnoxSecretImplementation = ReadFnoxSecret.implement(
  Effect.gen(function* () {
    const paths = yield* Path.Path;
    const readFrom = yield* makeReadFrom;

    return Effect.fn(function* ({ address }) {
      const [, file, name] = ADDRESS.exec(address) ?? [];
      if (name === undefined || (file && !paths.isAbsolute(file))) {
        return yield* SecretNotRead.make({
          reason:
            "write fnox://<name>, or fnox://<absolute path of a fnox.toml>#<name>",
        });
      }
      // `fnox` also looks for a file in this folder and above it, and such a file can run code. So
      // start it where there is none. The project here can be one that the user does not trust.
      const { root } = paths.parse(paths.resolve("."));
      const { secret } = yield* readFrom(FNOX, root)(
        ...(file === undefined ? [] : ["--config", file]),
        "get",
        name,
      );
      // `fnox` ends its output with a line break.
      return { secret: secret.replace(/\r?\n$/u, "") };
    });
  }),
);
