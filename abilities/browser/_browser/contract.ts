import { Schema } from "effect";

const { Array, Boolean, Int, String, Struct } = Schema;

/** The browser could not do it. */
export class BrowserFailed extends Schema.TaggedError<BrowserFailed>()(
  "BrowserFailed",
  { reason: String },
) {}
export const failed = (reason: string) => BrowserFailed.make({ reason });

export const Url = String.check(
  Schema.isPattern(/^https?:\/\/[^\s/?#@\\]+(?:[/?#]\S*)?$/iu),
).annotate({
  description:
    "With http or https, and without a user or a password. It can be on this computer, such as http://localhost:3000",
});

/** What a script reads in the page. */
export const Read = Struct({
  url: String,
  title: String,
  status: Schema.NullOr(Int).annotate({ description: "Of HTTP, if known" }),
  text: String.annotate({ description: "At most 30000 characters" }),
  length: Int.annotate({ description: "Of the whole text" }),
  frames: Array(String).annotate({
    description:
      "Parts from other websites, at most 50. Their text is not here, and only some of their errors are in `log`. You can open their address",
  }),
});
export const Page = Struct({
  ...Read.fields,
  ready: Boolean.annotate({
    description:
      "False if the text to wait for did not come in 15 seconds, or if a page still loaded something after 10 seconds. More can come then",
  }),
  truncated: Boolean,
  log: Array(String).annotate({
    description:
      "Errors in the console, requests that failed, dialogs, and each new window or download that the page wanted. At most 50. Suco hides the passwords, tokens and keys that it finds, but a secret can still be there",
  }),
  more: Boolean.annotate({ description: "If `log` or `frames` had more" }),
});

export const Size = Struct({
  pageWidth: Int.annotate({ description: "Over `width`, it does not fit" }),
  pageHeight: Int,
});
export const Picture = Struct({
  file: String,
  width: Int,
  height: Int,
  ...Size.fields,
});
