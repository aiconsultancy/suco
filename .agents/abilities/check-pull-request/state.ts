import { Schema } from "effect";

/** What the rules in `AGENTS.md` ask for before a merge. */
const REQUIRED = [
  { workflow: "Checks", name: "Quality checks" },
  { workflow: "PR title", name: "PR title" },
];
const ATTESTATION = [
  "Reviewed head (full SHA)",
  "Independent reviewer or session, and model",
  "Findings and resolution",
];
const ONLY_DOCUMENTATION = "N/A (documentation only)";
const PRIVATE = "@users.noreply.github.com";
/** The files that tell agents and tools how to work here, and this check itself. */
const RULES =
  /(?:^|\/)AGENTS\.md$|^(?:\.github|\.agents\/(?:skills|abilities\/(?:check|merge)-pull-request)|skills|scripts)\/|^(?:Makefile|mise\.toml|prek\.toml|\.release-please-manifest\.json|release-please-config\.json)$/u;

export const PullRequest = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  state: Schema.String,
  isDraft: Schema.Boolean,
  mergeable: Schema.String,
  headRefOid: Schema.String,
  headRefName: Schema.String,
  baseRefName: Schema.String,
  files: Schema.Array(Schema.Struct({ path: Schema.String })),
  changedFiles: Schema.Int,
  commits: Schema.Array(
    Schema.Struct({
      oid: Schema.String,
      authors: Schema.Array(Schema.Struct({ email: Schema.String })),
    }),
  ),
  statusCheckRollup: Schema.Array(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String),
      workflowName: Schema.optionalKey(Schema.String),
      startedAt: Schema.optionalKey(Schema.String),
      status: Schema.optionalKey(Schema.String),
      conclusion: Schema.optionalKey(Schema.String),
    }),
  ),
});

export const FIELDS = Object.keys(PullRequest.fields).join(",");

/** What is missing in the review that the text of the pull request records. */
const reviewProblems = ({
  body,
  headRefOid: head,
  files,
}: typeof PullRequest.Type) => {
  const [reviewed, ...others] = ATTESTATION.map((field) => {
    const line = body
      .split("\n")
      .find((text) => text.startsWith(`- ${field}:`));
    return line?.slice(field.length + 3).trim() ?? "";
  });
  if (reviewed === ONLY_DOCUMENTATION) {
    return files.every(({ path }) => path.endsWith(".md"))
      ? []
      : ["A review, because it changes more than documentation"];
  }
  if (reviewed !== head) {
    return [`A review of ${head} in the text of the pull request`];
  }
  return others.some((text) => text === "" || text.startsWith("pending"))
    ? ["The reviewer or the findings in the text of the pull request"]
    : [];
};

/** What needs a person: a review, or the yes of a maintainer. */
const personProblems = (pull: typeof PullRequest.Type) => {
  // The merge of this one makes a release.
  const missing = pull.headRefName.startsWith("release-please--")
    ? ["A maintainer, because only they merge a release"]
    : reviewProblems(pull);
  const rule = pull.files.find(({ path }) => RULES.test(path));
  if (rule !== undefined) {
    missing.push(`A maintainer, because it changes the rules in ${rule.path}`);
  }
  if (pull.files.length < pull.changedFiles) {
    missing.push("A maintainer, because GitHub does not list all its files");
  }
  return missing;
};

export const stateOf = (pull: typeof PullRequest.Type) => {
  const waiting: Array<string> = [];
  const missing = personProblems(pull);
  if (pull.baseRefName !== "main") {
    missing.push(`Its base is ${pull.baseRefName}, and not main`);
  }
  for (const { workflow, name } of REQUIRED) {
    // A check that ran again is there more than once.
    const latest = pull.statusCheckRollup
      .filter((check) => check.workflowName === workflow && check.name === name)
      .toSorted((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""))
      .at(-1);
    if (latest?.status !== "COMPLETED") {
      waiting.push(`The check "${name}"`);
    } else if (latest.conclusion !== "SUCCESS") {
      missing.push(
        `The check "${name}" ended with ${String(latest.conclusion)}`,
      );
    }
  }
  if (pull.mergeable === "UNKNOWN") {
    waiting.push("GitHub does not know yet if it can merge");
  } else if (pull.mergeable !== "MERGEABLE") {
    missing.push("It has conflicts with its base");
  }
  if (pull.state !== "OPEN" || pull.isDraft) {
    missing.push(pull.isDraft ? "It is a draft" : `It is ${pull.state}`);
  }
  for (const { oid, authors } of pull.commits) {
    if (authors.some(({ email }) => !email.endsWith(PRIVATE))) {
      missing.push(`Commit ${oid} shows a private email address`);
    }
  }
  return {
    title: pull.title,
    head: pull.headRefOid,
    ready: waiting.length === 0 && missing.length === 0,
    waiting,
    missing,
  };
};
