import { Schema } from "effect";
import { Ability, AbilityName } from "suco";
import { FileExists, FileNotWritten, WriteFile } from "suco/files";

export class CreateAbility extends Ability("create-ability", {
  description:
    "Scaffold a new ability in the project whose top folder is `repository`, so that all who work there can use it: its contract and its behaviour, in `.agents/abilities`. Search for an ability to reuse or compose first. Give `provider`, such as `hosts`, only in the repository of Suco itself: then it goes in the folder of that provider, with a test.",
  effect: "writes",
  input: {
    repository: Schema.NonEmptyString,
    provider: Schema.optionalKey(AbilityName),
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
