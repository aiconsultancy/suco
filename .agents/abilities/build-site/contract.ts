import { Schema } from "effect";
import { Ability } from "suco";
import { FileNotWritten, WriteFile } from "suco/abilities/write-file";

export class SiteNotBuilt extends Schema.TaggedError<SiteNotBuilt>()(
  "SiteNotBuilt",
  { path: Schema.String, reason: Schema.String },
) {}

export class BuildSite extends Ability("build-site", {
  description:
    "Build the website of Suco from `site` into `site/dist`, with a label for each ability. Start it in the top folder of the Suco repository.",
  effect: "destroys",
  input: {},
  output: { folder: Schema.String, labels: Schema.Int },
  errors: [SiteNotBuilt, FileNotWritten],
  uses: [WriteFile],
}) {}
