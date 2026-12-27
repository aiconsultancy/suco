import { Schema } from "effect";
import { Ability } from "suco";
import { errors, pagesIn, rest, secrets, upTo } from "../_pdf/index.ts";

export const MOST = 10;

export class RenderPdf extends Ability("render-pdf", {
  description:
    "Make a PNG image of each page of a PDF file, to look at a scan, a form, a drawing or a layout. The images go into a new folder.",
  effect: "writes",
  input: {
    ...pagesIn(MOST),
    folder: Schema.NonEmptyString.annotate({
      description: "The new folder. The folder that it is in must be there",
    }),
    maxPixels: upTo(200, 4000, "Of the longer side. Default: 1600"),
  },
  output: {
    ...rest,
    images: Schema.Array(
      Schema.Struct({ page: Schema.Int, path: Schema.String }),
    ),
  },
  errors,
  secrets,
}) {}
