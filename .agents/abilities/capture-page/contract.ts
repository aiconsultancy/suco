import { Schema } from "effect";
import { Ability } from "suco";
import { FileExists } from "suco/files";

/** The page did not load, did not get ready, or there is no browser. */
export class PageNotCaptured extends Schema.TaggedError<PageNotCaptured>()(
  "PageNotCaptured",
  { url: Schema.String, reason: Schema.String },
) {}

const Pixels = Schema.Int.check(
  Schema.isBetween({ minimum: 100, maximum: 5000 }),
);

export class CapturePage extends Ability("capture-page", {
  description:
    "What does a web page look like? Saves a PNG of it, with a new and empty browser that has no sign-ins. It needs Chrome or Chromium on this computer.",
  effect: "writes",
  input: {
    url: Schema.String.check(Schema.isPattern(/^https?:\/\//u)).annotate({
      description: "Also on this computer, such as http://localhost:3000",
    }),
    path: Schema.NonEmptyString.annotate({
      description: "The new file, such as page.png",
    }),
    waitFor: Schema.optionalKey(Schema.NonEmptyString).annotate({
      description:
        "A text that the page shows when it is ready. Use it for a page that loads its content later",
    }),
    width: Schema.optionalKey(Pixels),
    height: Schema.optionalKey(Pixels),
  },
  output: { path: Schema.String, title: Schema.String },
  errors: [PageNotCaptured, FileExists],
}) {}
