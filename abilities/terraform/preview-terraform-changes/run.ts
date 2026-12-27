import { Effect, Schema } from "effect";
import { failed, makeTerraform } from "../_terraform/index.ts";
import { LONGEST, MOST, PreviewTerraformChanges } from "./contract.ts";

const { Array, Json, optionalKey, Record, String, Struct } = Schema;

/**
 * A plan has all secrets in it. The shell deletes it, also if Suco is stopped or gone. The lines go into a
 * file first: with a pipe that nobody reads any more, the program would die and leave its lock. Without the
 * second `trap`, the shell of Debian does not come to the first one after a signal. The environment can
 * have arguments too, such as a `-var-file` that the plan needs. Those of Suco come after them and win, so that
 * no change and no drift is hidden.
 */
const SCRIPT = `program=$1; shift
folder=$(mktemp -d) || exit
trap 'rm -rf "$folder"' EXIT
trap 'exit 143' HUP INT PIPE TERM
"$program" workspace show || exit
"$program" plan -input=false -json -lock-timeout=20s -out="$folder/plan" \\
  -refresh=true -refresh-only=false -destroy=false -detailed-exitcode=false "$@" \\
  >"$folder/lines" 2>"$folder/errors"
code=$?
cat "$folder/lines"
cat "$folder/errors" >&2
[ "$code" = 0 ] || exit "$code"
printf '\\0'
"$program" show -no-color -json "$folder/plan" || exit
printf '\\0'
"$program" show -no-color -json=false "$folder/plan"`;

const Values = Record(String, Json).pipe(Schema.NullOr, optionalKey);
const Resource = Struct({
  address: String,
  previous_address: optionalKey(String),
  deposed: optionalKey(String),
  change: Struct({
    actions: Array(String),
    before: Values,
    after: Values,
    importing: optionalKey(Json),
  }),
});
type Resource = typeof Resource.Type;
const Plan = Struct({
  // The documentation says that a new version 1.x only adds something.
  format_version: String.check(Schema.isPattern(/^1\./u)),
  terraform_version: String,
  complete: optionalKey(Schema.Boolean),
  resource_changes: optionalKey(Array(Resource)),
  resource_drift: optionalKey(Array(Resource)),
  checks: optionalKey(
    Array(Struct({ address: Struct({ to_display: String }), status: String })),
  ),
});
/** They have nothing about a change that is not in the answer. */
const OTHERS =
  /^(?:applyable|configuration|errored|output_changes|planned_values|prior_state|relevant_attributes|timestamp|variables)$/u;

/** The first ones hurt the most, and what is not here the least. */
const ORDER = ["move", "import", "update", "forget", "replace", "delete"];
const actionOf = ({ change, previous_address: from }: Resource) => {
  const action = change.actions.join();
  if (action === "no-op") {
    return (change.importing && "import") || (from && "move") || "none";
  }
  return /^(?:delete,create|create,delete)$/u.test(action) ? "replace" : action;
};

/** In the text for people, each resource starts with such a line, and goes on to the next one or to a line of text. */
const BLOCK = /^ {1,2}# [^(\s].*(?:\n(?! {1,2}# [^(\s]|[^\s+}.-]).*)*/gmu;
/** The drift comes before the changes, and can have the same resource. */
const blockOf = (blocks: ReadonlyArray<string>, one: Resource) =>
  blocks.findLast((block) => {
    const [title = ""] = block.trimStart().split("\n");
    const start = `# ${one.address} `;
    // Not in the address, because a key can be any text.
    const old = /^\(deposed object (\w+)\)/u.exec(title.slice(start.length));
    return title.startsWith(start)
      ? old?.[1] === one.deposed
      : title.endsWith(` moved to ${one.address}`);
  });

export const PreviewTerraformChangesImplementation =
  PreviewTerraformChanges.implement(
    Effect.map(makeTerraform, (terraform) =>
      Effect.fn(function* ({ varFiles = [], ...call }) {
        const { name, workspace, warnings, reply, text, hide } =
          yield* terraform(
            call,
            SCRIPT,
            varFiles.map((file) => `-var-file=${file}`),
          );
        const plan = yield* Schema.decodeUnknownEffect(Plan)(reply).pipe(
          Effect.mapError(({ message }) => failed(message)),
        );
        const { resource_changes: all = [], resource_drift: drift = [] } = plan;
        const changes = all
          .map((one) => ({ ...one, action: actionOf(one) }))
          .filter(({ action }) => action !== "none")
          .toSorted(
            (one, other) =>
              ORDER.indexOf(other.action) - ORDER.indexOf(one.action),
          );
        const counts = [...Map.groupBy(changes, ({ action }) => action)].map(
          ([action, { length }]) => [action, length] as const,
        );
        const found = [...text.matchAll(BLOCK)];
        const blocks = found.map(([block]) => block);
        const end = (found.at(-1)?.index ?? 0) + (blocks.at(-1)?.length ?? 0);
        const cut = (part: string) => {
          // Most of what is new has many of these, and they say nothing.
          const known = part.replaceAll(
            /^ *\+ .* = \(known after apply\)\n/gmu,
            "",
          );
          const whole = hide(known.trim());
          const more = whole.length - LONGEST;
          return more > 0
            ? `${whole.slice(0, LONGEST).toWellFormed()}\n… and ${more} more characters`
            : whole;
        };
        return {
          program: `${name} ${plan.terraform_version}`,
          workspace,
          counts: Object.fromEntries(counts),
          first: changes.slice(0, MOST).map((one) => ({
            address: hide(one.address),
            action: one.action,
            text: cut(blockOf(blocks, one) ?? "Suco did not find its text"),
          })),
          summary: cut(text.slice(end)),
          drift: drift.map((one) => {
            const { before, after } = one.change;
            const names = Object.keys({ ...before, ...after }).filter(
              (key) => !Bun.deepEquals(before?.[key], after?.[key]),
            );
            const what = after ? `other ${names.join(", ")}` : "deleted";
            return hide(`${one.address}: ${what}`);
          }),
          checks: (plan.checks ?? [])
            .filter(({ status }) => status !== "pass")
            .map(({ address, status }) =>
              hide(`${address.to_display}: ${status}`),
            ),
          warnings: warnings.map(cut),
          isComplete: plan.complete ?? null,
          notShown: Object.entries(Object(reply)).flatMap(([key, value]) =>
            key in Plan.fields ||
            OTHERS.test(key) ||
            Bun.deepEquals(value, []) ||
            Bun.deepEquals(value, {})
              ? []
              : [key],
          ),
        };
      }),
    ),
  );
