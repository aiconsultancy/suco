import { Effect, FileSystem, Path, Schedule, Schema } from "effect";
import { FileExists } from "suco/files";
import { CapturePage, PageNotCaptured } from "./contract.ts";

const PATIENCE = "20 seconds";
const quote = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

export const CapturePageLive = CapturePage.live(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;

    return ({ url, path, waitFor = "", width = 1280, height = 800 }) => {
      const failed = (reason: string) => PageNotCaptured.make({ url, reason });
      const ask = <A>(work: () => Promise<A>) =>
        Effect.tryPromise({ try: work, catch: (e) => failed(String(e)) });
      // Without `url: false`, this can use the open browser of the user.
      const backend = { type: "chrome", url: false } as const;
      // Bun keeps the browser for the next page, and stops it when Suco stops.
      const page = Effect.acquireRelease(
        Effect.try({
          try: () => new Bun.WebView({ width, height, backend }),
          catch: (e) => failed(String(e)),
        }),
        (view) =>
          Effect.sync(() => {
            view.close();
          }),
      );

      return Effect.gen(function* () {
        const view = yield* page;
        yield* ask(() => view.navigate(url));
        // The size of the view counts the frame of a window, which the picture does not have.
        yield* ask(() =>
          view.cdp("Emulation.setDeviceMetricsOverride", {
            width,
            height,
            deviceScaleFactor: 1,
            mobile: false,
          }),
        );
        if (waitFor !== "") {
          const text = yield* quote(waitFor).pipe(Effect.orDie);
          const isReady = ask(() =>
            view.evaluate<boolean>(
              `(document.body?.innerText ?? "").includes(${text})`,
            ),
          );
          yield* Effect.repeat(isReady, {
            until: (ready) => ready,
            schedule: Schedule.spaced("100 millis"),
          });
        }
        const title = yield* ask(() => view.evaluate<string>("document.title"));
        const png = yield* ask(() => view.screenshot({ encoding: "buffer" }));
        const folder = paths.dirname(path);
        yield* fs.makeDirectory(folder, { recursive: true }).pipe(
          // It does not replace a file.
          Effect.andThen(fs.writeFile(path, png, { flag: "wx" })),
          Effect.mapError(({ reason, message }) =>
            reason._tag === "AlreadyExists"
              ? FileExists.make({ path })
              : failed(message),
          ),
        );
        return { path, title };
      }).pipe(
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: PATIENCE,
          orElse: () =>
            failed(
              waitFor === ""
                ? `It did not load in ${PATIENCE}`
                : `It did not show "${waitFor}" in ${PATIENCE}`,
            ),
        }),
      );
    };
  }),
);
