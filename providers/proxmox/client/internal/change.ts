import { Effect, Schema } from "effect";
import { optional } from "../schemas.ts";

export interface Change {
  readonly method: "create" | "delete";
  /** After the path of the guest, such as `/status/start`. */
  readonly place: string;
  readonly args?: string;
  /** The state that the guest must have after that. */
  readonly until?: "running" | "stopped";
}

/** If HA manages the guest, the task only tells HA, and the guest follows some seconds later. */
const followHa = (until: string) => `for _ in $(seq 120); do
  case "$now" in
    *'"status":"${until}"'*) break ;;
    *'"managed":1'*) ;;
    *) break ;;
  esac
  case "$task" in *'"exitstatus":"OK"'* | *'"exitstatus":"WARNINGS: '*) ;; *) break ;; esac
  sleep 2
  now=$(read_status)
done
`;

/**
 * `pvesh` waits for the end of a task and prints its ID. **It ends with 0 also if the task failed**,
 * so ask what became of it.
 */
export const changeScript = (
  { node, path }: { readonly node: string; readonly path: string },
  { method, place, args = "", until }: Change,
) => `read_status() { ask get ${path}/status/current --output-format json; }
out=$(ask ${method} ${path}${place} ${args})
upid=$(printf '%s\n' "$out" | grep -o 'UPID:[^"[:space:]]*' | tail -n 1)
[ -n "$upid" ] || { echo "Proxmox gave no task: $out" >&2; exit 1; }
for _ in $(seq 600); do
  task=$(ask get "/nodes/${node}/tasks/$upid/status" --output-format json)
  case "$task" in *'"status":"running"'*) sleep 2 ;; *) break ;; esac
done
now=$(read_status)
${until === undefined ? "" : followHa(until)}printf '{"task":%s,"now":%s}' "$task" "$now"
`;

/** What the script prints. */
export const Changed = Schema.Struct({
  task: Schema.Struct({ exitstatus: optional(Schema.String) }),
  now: Schema.Struct({ status: Schema.String }),
}).pipe(Schema.fromJsonString);

/** The state of the guest, or why the change is not done. */
export const outcomeOf = (
  { task, now }: typeof Changed.Type,
  name: string,
  { until }: Change,
): Effect.Effect<string, string> => {
  const end = task.exitstatus ?? "Proxmox is still at work on it";
  if (end !== "OK" && !/^WARNINGS: \d+$/u.test(end)) {
    return Effect.fail(end);
  }
  return until === undefined || now.status === until
    ? Effect.succeed(now.status)
    : Effect.fail(`${name} is ${now.status}, and not ${until}`);
};
