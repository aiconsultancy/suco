import { Schema } from "effect";
import { Ability } from "suco";
import { timeoutSeconds, upTo } from "../_git/index.ts";

export class FolderUnreadable extends Schema.TaggedError<FolderUnreadable>()(
  "FolderUnreadable",
  { folder: Schema.String, reason: Schema.String },
) {}

export const GitRepository = Schema.Struct({
  path: Schema.String,
  branch: Schema.NullOr(Schema.String),
  changes: Schema.Int,
  unpushed: Schema.NullOr(Schema.Int),
  stashes: Schema.Int,
  lastCommitDaysAgo: Schema.NullOr(Schema.Int),
});

export class ReadGitRepositories extends Ability("read-git-repositories", {
  description:
    "Find every Git repository below a folder and read what would be lost if this computer breaks: the branch, uncommitted changes, commits ahead of the upstream, stashes, and the age of the last commit. It changes nothing, not the index, and uses no network. It is for folders with your own repositories: filters of a repository can still run on a changed file.",
  effect: "reads",
  input: {
    folder: Schema.optionalKey(Schema.NonEmptyString),
    maxDepth: upTo(0, 10, "Default: 3"),
    maxRepositories: upTo(1, 500, "Default: 50"),
    timeoutSeconds,
  },
  output: {
    repositories: Schema.Array(GitRepository),
    unreadable: Schema.Array(
      Schema.Struct({ path: Schema.String, reason: Schema.String }),
    ).annotate({ description: "Repositories and folders, and why" }),
    more: Schema.Boolean,
  },
  errors: [FolderUnreadable],
}) {}
