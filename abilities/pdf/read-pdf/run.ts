import { Effect } from "effect";
import { failed, makePdf, rangeOf, restOf } from "../_pdf/index.ts";
import { MOST, ReadPdf } from "./contract.ts";

/** Of all pages of a call together. */
const LONGEST = 32_000;
/** In letters and digits. A stamp and a line at the edge of a page have fewer. */
const LITTLE = 200;

export const ReadPdfImplementation = ReadPdf.implement(
  Effect.gen(function* () {
    const pdf = yield* makePdf;

    return Effect.fn(
      function* ({ file, from = 1, to = Infinity, columns }, { secrets }) {
        const { path, found, copyAllowed, said } = yield* pdf.open(
          file,
          secrets,
        );
        const last = Math.min(to, found, from + MOST - 1);
        const { stdout, stderr } = yield* pdf.run("pdftotext", [
          ...(columns ? [] : ["-layout"]),
          ...rangeOf(from, last),
          "-enc",
          "UTF-8",
          path,
          "-",
        ]);
        // Each page ends with a form feed.
        const texts = stdout.split("\f").slice(0, -1);
        if (texts.length !== last - from + 1) {
          return yield* failed(`A page cannot be read. ${stderr}`);
        }
        const pages = texts
          .filter(
            (_, index) =>
              index === 0 ||
              texts.slice(0, index + 1).join("").length <= LONGEST,
          )
          .map((text, index) => ({
            page: from + index,
            text: text.trimEnd().slice(0, LONGEST),
            truncated: text.trimEnd().length > LONGEST,
          }));
        return {
          ...restOf(found, from + pages.length - 1, said + stderr),
          pages,
          littleText: pages.flatMap(({ page, text }) =>
            text.replace(/[^\p{L}\p{N}]/gu, "").length < LITTLE ? [page] : [],
          ),
          copyAllowed,
        };
      },
      (work, { timeoutSeconds }) => pdf.read(work, timeoutSeconds),
    );
  }),
);
