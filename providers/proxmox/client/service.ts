import { DateTime, Effect, Option, Schema } from "effect";
import { makeRunOnHost } from "suco/hosts";
import { GuestNotFound, ProxmoxFailed, SnapshotNotFound } from "./errors.ts";
import {
  Flag,
  Int,
  isYes,
  NodeName,
  optional,
  type ProxmoxHost,
  type ProxmoxSnapshot,
} from "./schemas.ts";

/** A text as one argument in a script. */
export const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * `pvesh` ends with 255 if it fails, which `ssh` does if it does not reach the host. With this, a
 * script says that it was reached.
 */
const ASK = `set -e
ask() { pvesh "$@" || exit 1; }
`;

/** Make a function that runs a script with `ask <arguments of pvesh>` on a node, and reads its JSON. */
export const makeAskProxmox = Effect.map(
  makeRunOnHost,
  (runOnHost) =>
    ({ sudo = false, ...given }: ProxmoxHost) =>
    <A>(
      script: string,
      reply: Schema.Codec<A, string>,
      timeoutSeconds = 120,
    ) => {
      const failed = (reason: string) =>
        ProxmoxFailed.make({ address: given.address, reason });
      return runOnHost(
        { ...given, name: given.address },
        { script: `${ASK}${script}`, sudo, timeoutSeconds },
      ).pipe(
        Effect.flatMap(({ ok, stdout, stderr, problem }) =>
          ok
            ? Schema.decodeEffect(reply)(stdout).pipe(
                Effect.mapError(({ message }) => failed(message)),
              )
            : failed(
                [problem, stderr.trim()].filter(Boolean).join(": ") ||
                  "pvesh failed",
              ),
        ),
      );
    },
);

const Guests = Schema.Struct({
  vmid: Int,
  type: Schema.Literals(["qemu", "lxc"]),
  node: NodeName,
  name: optional(Schema.String),
}).pipe(Schema.Array, Schema.fromJsonString);

const Status = Schema.Struct({
  status: Schema.String,
}).pipe(Schema.fromJsonString);

const Snapshots = Schema.Struct({
  name: Schema.String,
  snaptime: optional(Int),
  description: optional(Schema.String),
  parent: optional(Schema.String),
  vmstate: optional(Flag),
}).pipe(Schema.Array, Schema.fromJsonString);

/** The one with this name, before something is done to it that nobody can take back. */
export const findSnapshot = (
  snapshots: ReadonlyArray<typeof ProxmoxSnapshot.Type>,
  snapshot: string,
) =>
  Effect.fromOption(
    Option.fromUndefinedOr(snapshots.find(({ name }) => name === snapshot)),
    () =>
      SnapshotNotFound.make({
        snapshot,
        snapshots: snapshots.map(({ name }) => name),
      }),
  );

/** Longer than the time that Proxmox gives a guest to stop. */
const MOST_SECONDS = 1800;

/** Make a function that finds one guest of the cluster, and gives what one can do with it. */
export const makeFindGuest = Effect.map(makeAskProxmox, (askProxmox) =>
  Effect.fnUntraced(function* ({
    guest: wanted,
    ...host
  }: ProxmoxHost & { readonly guest: number | string }) {
    const ask = askProxmox(host);
    const guests = yield* ask(
      "ask get /cluster/resources --type vm --output-format json",
      Guests,
    );
    const [found, ...others] = guests.filter(({ vmid, name }) =>
      [String(vmid), name].includes(String(wanted)),
    );
    if (found === undefined || others.length > 0) {
      return yield* GuestNotFound.make({
        guest: String(wanted),
        guests: guests.map(({ vmid, name = "" }) => `${vmid} ${name}`.trim()),
      });
    }
    const { vmid: id, name = String(id), node, type } = found;
    const path = `/nodes/${node}/${type}/${id}`;
    const kind = type === "lxc" ? ("container" as const) : ("vm" as const);
    const readStatus = `ask get ${path}/status/current --output-format json`;

    return {
      guest: { id, name, node, kind },
      status: ask(readStatus, Status).pipe(Effect.map(({ status }) => status)),
      /**
       * Do something to its path, such as `create /status/start`. `pvesh` waits for the end of a
       * task, but not for one of another node in each version. So wait until nothing locks it.
       */
      change: (method: "create" | "delete", place: string, args = "") =>
        ask(
          `ask ${method} ${path}${place} ${args} >/dev/null
for _ in $(seq 600); do
  now=$(${readStatus})
  case "$now" in *'"lock":'*) sleep 2 ;; *) printf '%s' "$now"; exit ;; esac
done
echo "Proxmox is still at work on it" >&2
exit 1
`,
          Status,
          MOST_SECONDS,
        ).pipe(Effect.map(({ status }) => status)),
      /** Oldest first. */
      snapshots: ask(
        `ask get ${path}/snapshot --output-format json`,
        Snapshots,
      ).pipe(
        Effect.map((all) =>
          all
            // This one is not a snapshot, but the guest as it is now.
            .filter((one) => one.name !== "current")
            .toSorted((a, b) => (a.snaptime ?? 0) - (b.snaptime ?? 0))
            .map(({ snaptime, vmstate, description, ...one }) => ({
              ...one,
              ...(snaptime === undefined
                ? {}
                : {
                    time: DateTime.formatIso(
                      DateTime.makeUnsafe(snaptime * 1000),
                    ),
                  }),
              ...(description === undefined
                ? {}
                : { description: description.trim() }),
              withMemory: isYes(vmstate),
            })),
        ),
      ),
    };
  }),
);
