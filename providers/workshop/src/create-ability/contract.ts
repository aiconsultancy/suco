import { Schema } from "effect";
import { Ability, AbilityName } from "suco";
import { FileExists, FileNotWritten, WriteFile } from "suco/files";

export class CreateAbility extends Ability("create-ability", {
  description:
    "Scaffold a new ability in the repository of Suco: its contract, implementation and test. It goes in the folder of its provider, such as `hosts`. Search for an ability to reuse or compose first.",
  effect: "writes",
  input: {
    repository: Schema.NonEmptyString,
    provider: AbilityName,
    name: AbilityName,
    description: Schema.NonEmptyString,
  },
  output: {
    files: Schema.Array(Schema.String),
    nextSteps: Schema.Array(Schema.String),
  },
  errors: [FileExists, FileNotWritten],
  uses: [WriteFile],
}) {}
