import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { FileNotWritten, ReplaceFile } from "suco/files";

export class PackageNotBuilt extends Schema.TaggedError<PackageNotBuilt>()(
  "PackageNotBuilt",
  { reason: Schema.String },
) {}

export class BuildPackage extends Ability("build-package", {
  description:
    "Make the npm package of Suco in `dist/npm`: the sources for Bun, and compiled files with types for all others. It does not publish it. Start it in the top folder of the Suco repository.",
  effect: "destroys",
  input: {},
  output: { folder: Schema.String, version: Schema.String },
  errors: [PackageNotBuilt, CommandFailed, FileNotWritten],
  uses: [ReplaceFile],
}) {}
