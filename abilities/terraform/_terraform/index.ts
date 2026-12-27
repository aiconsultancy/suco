import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { makeExecute } from "suco/commands";
import { hideSecrets } from "suco/hide";
import { makeHide } from "./secrets.ts";

const { fromJsonString, Int, NonEmptyString, optionalKey, String, Struct } =
  Schema;

export class TerraformFailed extends Schema.TaggedError<TerraformFailed>()(
  "TerraformFailed",
  { reason: String },
) {}
export const failed = (reason: string) =>
  TerraformFailed.make({ reason: hideSecrets(reason).trim().slice(0, 4000) });

const Program = Schema.Literals(["terraform", "tofu"]);
export const input = {
  folder: optionalKey(
    NonEmptyString.annotate({
      description: "Where the `.tf` files are. Default: the current folder",
    }),
  ),
  program: optionalKey(
    Program.annotate({
      description: "Only needed if `.terraform.lock.hcl` does not say it",
    }),
  ),
};
export const about = {
  program: String,
  workspace: String.annotate({
    description: "Which state it is, such as default or production",
  }),
};

/** One of the lines that `plan -json` prints. */
const Diagnostic = Struct({
  diagnostic: Struct({
    severity: String,
    summary: String,
    detail: optionalKey(String),
    range: optionalKey(
      Struct({ filename: String, start: Struct({ line: Int }) }),
    ),
  }),
});
const diagnosticsIn = (lines: ReadonlyArray<string>, severity: string) =>
  lines
    .map((line) => Schema.decodeOption(fromJsonString(Diagnostic))(line))
    .flatMap(Option.toArray)
    .filter(({ diagnostic }) => diagnostic.severity === severity)
    .map(({ diagnostic: { summary, detail, range } }) =>
      [range && `${range.filename}:${range.start.line}`, summary, detail]
        .filter(Boolean)
        .join(": "),
    );

/** Where each program gets its providers from. `init` writes it into the lock file. */
const REGISTRIES = {
  terraform: "registry.terraform.io/",
  tofu: "registry.opentofu.org/",
};

/**
 * Make a function that runs a script of `sh` in a folder, with the right program as `$1`. It prints three
 * parts with a zero byte between them: the workspace and then other lines, a JSON, and a text for people.
 */
export const makeTerraform = Effect.gen(function* () {
  const execute = yield* makeExecute;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;

  /** A wrong one can plan something else, so Suco does not guess. */
  const programFor = Effect.fnUntraced(function* (folder: string) {
    const lock = yield* fs
      .readFileString(paths.join(folder, ".terraform.lock.hcl"))
      .pipe(Effect.orElseSucceed(() => ""));
    const [name, other] = Program.literals.filter((one) =>
      lock.includes(REGISTRIES[one]),
    );
    return name && !other
      ? name
      : yield* failed(
          `No .terraform.lock.hcl in ${folder} says if this is for Terraform or for OpenTofu. Run \`terraform init\` or \`tofu init\` there first, or say it in \`program\``,
        );
  });

  return Effect.fnUntraced(
    function* (
      { folder = ".", program }: Schema.Struct.Type<typeof input>,
      script: string,
      args: ReadonlyArray<string>,
    ) {
      const at = paths.resolve(folder);
      const name = program ?? (yield* programFor(at));
      const { exitCode, stdout, stderr } = yield* execute(
        "sh",
        ["-c", script, "sh", name, ...args],
        {
          folder: at,
          env: {
            TF_IN_AUTOMATION: "1",
            CHECKPOINT_DISABLE: "1",
            // With `TF_LOG`, a long log would come before the reason of an error.
            TF_LOG_PATH: "/dev/null",
          },
        },
      );
      const [head = "", json = "", text = ""] = stdout.split("\0");
      const [workspace = "", ...lines] = head.split("\n");
      if (exitCode !== 0) {
        const errors = diagnosticsIn(lines, "error").join("\n\n");
        return yield* failed(
          errors || stderr || `${name} ended with ${exitCode}`,
        );
      }
      const reply = yield* Schema.decodeEffect(fromJsonString(Schema.Json))(
        json,
      );
      const warnings = diagnosticsIn(lines, "warning");
      const hide = makeHide(reply, json);
      return { name, workspace, warnings, reply, text, hide };
    },
    Effect.catchTags({
      CommandFailed: ({ reason }) => failed(reason),
      SchemaError: ({ message }) => failed(message),
    }),
    Effect.timeoutOrElse({
      duration: "15 minutes",
      orElse: () => failed("It was not ready in 15 minutes"),
    }),
  );
});
