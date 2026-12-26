import { Schema } from "effect";
import { Ability } from "suco";

export class DocsNotBuilt extends Schema.TaggedError<DocsNotBuilt>()(
  "DocsNotBuilt",
  { reason: Schema.String },
) {}

export class BuildDocs extends Ability("build-docs", {
  description:
    "Build the website of the documentation in `dist/docs`: one page for each Markdown file in the contents `docs/README.md`, a reference of all abilities, and an index for the search. It does not publish it. Start it in the top folder of the Suco repository.",
  effect: "destroys",
  input: {},
  output: { folder: Schema.String, pages: Schema.Int },
  errors: [DocsNotBuilt],
}) {}
