import { Buffer } from "node:buffer";
import { Effect, FileSystem, Path } from "effect";
import { failed, makePdf, rangeOf, restOf } from "../_pdf/index.ts";
import { MOST, RenderPdf } from "./contract.ts";

/** Each complete PNG file ends with this. If a disk is full, `pdftoppm` can end well with half a file. */
const PNG_END = Buffer.from("0000000049454e44ae426082", "hex");

export const RenderPdfImplementation = RenderPdf.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const pdf = yield* makePdf;

    return ({ timeoutSeconds, ...input }, { secrets }) => {
      const { from = 1, to = Infinity, maxPixels = 1600 } = input;
      const make = Effect.fnUntraced(function* (draft: string, folder: string) {
        const { path, found, said } = yield* pdf.open(input.file, secrets);
        const last = Math.min(to, found, from + MOST - 1);
        yield* fs.makeDirectory(draft);
        const { stderr } = yield* pdf.run(
          "pdftoppm",
          [
            "-png",
            "-scale-to",
            String(maxPixels),
            ...rangeOf(from, last),
            path,
            "page",
          ],
          { folder: draft },
        );
        const names = (yield* fs.readDirectory(draft)).toSorted();
        if (names.length !== last - from + 1) {
          return yield* failed(`A page has no image. ${stderr}`);
        }
        yield* Effect.forEach(names, (name, index) =>
          fs.readFile(paths.join(draft, name)).pipe(
            Effect.filterOrFail(
              (b) => Buffer.from(b.subarray(-12)).equals(PNG_END),
              () =>
                failed(
                  `The image of page ${String(from + index)} is not complete. ${stderr}`,
                ),
            ),
          ),
        );
        return {
          ...restOf(found, last, said + stderr),
          images: names.map((name, index) => ({
            page: from + index,
            path: paths.join(folder, name),
          })),
        };
      });
      // It fails if there is a folder with files now.
      return pdf.write(input.folder, make, fs.rename, timeoutSeconds);
    };
  }),
);
