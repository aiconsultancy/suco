import { Effect } from "effect";
import { within } from "../_browser/browser.ts";
import { makeOpenBrowser } from "../_browser/page.ts";
import { ReadBrowserPage } from "./contract.ts";

export const ReadBrowserPageImplementation = ReadBrowserPage.implement(
  Effect.map(makeOpenBrowser, (openBrowser) =>
    Effect.fn(
      function* ({ url, waitFor, from = 0, widths = [], wholePage = false }) {
        const page = yield* openBrowser();
        const open = Effect.fnUntraced(function* (width: number) {
          yield* page.open(url, width);
          if (waitFor !== undefined) {
            yield* page.waitFor(waitFor);
          }
          yield* page.settle;
        });
        yield* open(widths[0] ?? 1280);
        const now = yield* page.look(from);
        const screenshots = yield* Effect.forEach(widths, (width, index) =>
          // A page can look at the width only when it starts.
          (index === 0 ? Effect.void : open(width)).pipe(
            Effect.andThen(page.shoot(width, wholePage)),
          ),
        );
        return { ...now, ...page.readLog(), screenshots };
      },
      Effect.scoped,
      within(180, "all of it"),
    ),
  ),
);
