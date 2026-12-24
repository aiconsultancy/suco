import { Schema } from "effect";
import { Ability } from "suco";
import { FileNotWritten, ReplaceFile } from "suco/files";
import { CommandFailed } from "../_commands/run.ts";

export class BinaryNotBuilt extends Schema.TaggedError<BinaryNotBuilt>()(
  "BinaryNotBuilt",
  { reason: Schema.String },
) {}

export class BuildBinary extends Ability("build-binary", {
  description:
    "Compile Suco for this computer, as a release has it, such as `dist/suco-linux-x64.tar.gz`. It needs no Bun, and has the licences of all software in it. Start it in the top folder of the Suco repository.",
  effect: "destroys",
  input: {},
  output: {
    archive: Schema.String,
    bun: Schema.String,
    packages: Schema.Array(Schema.String),
  },
  errors: [BinaryNotBuilt, CommandFailed, FileNotWritten],
  uses: [ReplaceFile],
}) {}
