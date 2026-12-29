import { Schema } from "effect";
import { Ability } from "suco";

export class DiagramWriteFailed extends Schema.TaggedError<DiagramWriteFailed>()(
  "DiagramWriteFailed",
  { reason: Schema.String },
) {}

export class DrawArchitecture extends Ability("draw-architecture", {
  description:
    "Regenerate the architecture diagrams in docs/theme/diagrams from the Suco repository root.",
  effect: "writes",
  input: {},
  output: { files: Schema.Array(Schema.String) },
  errors: [DiagramWriteFailed],
}) {}
