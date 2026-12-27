import { Effect, FileSystem, Path, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { within } from "../_browser/browser.ts";
import { failed } from "../_browser/contract.ts";
import { makeOpenBrowser } from "../_browser/page.ts";
import { Comparison, MakeReviewCard } from "./contract.ts";
import { CARD, STYLE } from "./scripts.ts";

const { Int, NullOr, optionalKey, Struct } = Schema;
const Card = Struct({
  problem: optionalKey(Schema.String),
  comparison: optionalKey(NullOr(Comparison)),
  /** Not there if there is no difference, because then there is no card. */
  size: optionalKey(Struct({ width: Int, height: Int })),
});
const Shot = Struct({ data: Schema.Uint8ArrayFromBase64 });

export const MakeReviewCardImplementation = MakeReviewCard.implement(
  Effect.gen(function* () {
    const openBrowser = yield* makeOpenBrowser;
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    return Effect.fn(
      function* ({ before, after, marks = [], ...input }) {
        const names = before === undefined ? [after] : [after, before];
        const files = yield* Effect.forEach(
          names,
          Effect.fnUntraced(function* (name) {
            const { type, size } = yield* fs.stat(name);
            // A pipe or a device can go on for ever.
            if (type !== "File" || size > 25_000_000) {
              return yield* failed(`${name} is no file of at most 25 MB`);
            }
            return Base64.encode(yield* fs.readFile(name));
          }),
        );
        const { ask, evaluate } = yield* openBrowser();
        const card = { ...input, style: STYLE, names, files, marks };
        const made = yield* evaluate(CARD, Card, card);
        const { problem, comparison = null, size } = made;
        if (problem !== undefined) {
          return yield* failed(problem);
        }
        if (size === undefined) {
          return { file: null, comparison };
        }
        const clip = { x: 0, y: 0, scale: 1, ...size };
        const params = { format: "png", captureBeyondViewport: true, clip };
        const { data } = yield* ask("Page.captureScreenshot", params, Shot, 60);
        if (data.length > 10_000_000) {
          return yield* failed("GitHub takes at most 10 MB. Give a crop");
        }
        const file = paths.resolve(input.file);
        yield* fs.makeDirectory(paths.dirname(file), { recursive: true });
        // With this flag, it replaces nothing.
        yield* fs.writeFile(file, data, { flag: "wx" });
        return { file, comparison };
      },
      Effect.scoped,
      Effect.catchTag("PlatformError", ({ message }) => failed(message)),
      within(180, "all of it"),
    );
  }),
);
