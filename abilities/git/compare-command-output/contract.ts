import { Schema } from "effect";
import { Ability } from "suco";
import { CommandFailed } from "suco/commands";
import { upTo } from "../_git/index.ts";

const { Boolean, Int, NonEmptyString, optionalKey, String, Struct } = Schema;
const Command = Schema.NonEmptyArray(String);
const Side = Struct({ commit: String, exitCode: Int });

export class CompareCommandOutput extends Ability("compare-command-output", {
  description:
    "What does a program print before and after the work in a Git repository? Runs one command in a temporary copy of an older commit, and then in the folder as it is now, and gives the difference as Markdown for a pull request. The command runs two times, with the real settings and rights of the user, so take one that changes nothing. Read the Markdown before you publish it, because an output can have secrets.",
  effect: "destroys",
  input: {
    folder: optionalKey(NonEmptyString),
    base: optionalKey(NonEmptyString).annotateKey({
      description:
        "Such as origin/main, HEAD or a tag. Before is the commit where the work left it. Default: main",
    }),
    command: Command.annotate({
      description:
        'Program and arguments, such as ["git","log","-1"]. There is no shell',
    }),
    setup: optionalKey(Command).annotateKey({
      description:
        'Runs first in the copy, which has no installed packages, such as ["bun","install"]',
    }),
    ignore: optionalKey(String.check(Schema.isPattern(/^.+$/u))).annotateKey({
      description:
        "A regular expression for what is different each time, such as [0-9]+ms. Each hit becomes …",
    }),
    timeoutSeconds: upTo(1, 300, "For all of it. Default: 300"),
  },
  output: {
    isSame: Boolean.annotate({
      description: "Then there is no evidence of a change",
    }),
    before: Side,
    after: Side,
    hasUncommittedChanges: Boolean,
    markdown: String,
  },
  errors: [CommandFailed],
}) {}
