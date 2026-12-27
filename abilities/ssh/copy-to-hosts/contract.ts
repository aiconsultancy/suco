import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { hostsOutput, ScriptOptions, SshHost } from "suco/hosts";

/** The source cannot be copied, or the files are too many or too large. Nothing was sent. */
export class CopyInvalid extends Schema.TaggedError<CopyInvalid>()(
  "CopyInvalid",
  { reason: Schema.String },
) {}

const Source = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.isPattern(/^[^\0\r\n]+$/u),
).annotate({ description: "A file on this computer, or a link to one" });

const Destination = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.isPattern(/^\/[^\0\r\n]*[^\0\r\n/]$/u),
).annotate({
  description:
    "An absolute path on the server, with the name of the file. It is not `/` and does not end with `/`",
});

const Mode = Schema.String.check(Schema.isPattern(/^[0-7]{3,4}$/u)).annotate({
  description:
    "The rights of the file in octal, such as 0600. Without it, a new file gets the rights of the file on this computer, and a file that is there keeps its own",
});

const File = Schema.Struct({
  source: Source,
  destination: Destination,
  mode: Schema.optionalKey(Mode),
});
export type File = typeof File.Type;

export const Status = Schema.Literals([
  "written",
  "unchanged",
  "kept",
  "failed",
]).annotate({
  description:
    "`kept` if the file there has other content, and `replace` is not true",
});

export class CopyToHosts extends Ability("copy-to-hosts", {
  description:
    "Copy one to 20 files of this computer to absolute paths on one or more servers over SSH, 5 MB in all. A file appears under its name only when it is complete, by a copy beside it and a rename. It copies no folders and no symbolic links; use rsync for a folder.",
  effect: "destroys",
  input: {
    // With `NonEmptyArray`, the tool would describe a host two times.
    hosts: Schema.Array(SshHost).check(Schema.isMinLength(1)),
    files: Schema.Array(File)
      .check(Schema.isMinLength(1), Schema.isMaxLength(20))
      .annotate({
        description:
          "One to 20 files, 5 MB in total, checked before it connects",
      }),
    replace: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Replace a file on the server that has other content. Default: false",
      }),
    ),
    sudo: ScriptOptions.fields.sudo,
    timeoutSeconds: ScriptOptions.fields.timeoutSeconds,
  },
  output: hostsOutput({
    files: Schema.Array(
      Schema.Struct({
        destination: Schema.String,
        status: Status,
        reason: Schema.optionalKey(
          Schema.String.annotate({ description: "Why it failed" }),
        ),
      }),
    ),
  }),
  errors: [CopyInvalid, CommandFailed],
}) {}
