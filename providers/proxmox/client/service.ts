import { DateTime, Effect, Option, Schema } from "effect";
import { makeRunOnHost } from "suco/hosts";
import { GuestNotFound, ProxmoxFailed, SnapshotNotFound } from "./errors.ts";
import {
  type Change,
  Changed,
  changeScript,
  outcomeOf,
} from "./internal/change.ts";
import {
  Flag,
  Int,
  isYes,
  NodeName,
  optional,
  type ProxmoxHost,
  type ProxmoxSnapshot,
} from "./schemas.ts";

/** Quote a text as one argument of a script. */
export const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * `pvesh` ends with 255 if it fails, and so does `ssh` if it cannot connect. This gives a failure
 * of `pvesh` another code, so that the two are different.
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
      { changes = false } = {},
    ) => {
      const failed = (reason: string) =>
        ProxmoxFailed.make({ address: given.address, reason });
      return runOnHost(
        { ...given, name: given.address },
        {
          // An empty first line says that the script has started on the node.
          script: `${ASK}${changes ? "echo\n" : ""}${script}`,
          sudo,
          timeoutSeconds: changes ? 3600 : 120,
        },
      ).pipe(
        Effect.flatMap(({ ok, stdout, stderr, problem }) =>
          ok
            ? Schema.decodeEffect(reply)(stdout).pipe(
                Effect.mapError(({ message }) => failed(message)),
              )
            : failed(
                [
                  problem,
                  stderr.trim(),
                  // Proxmox continues without the connection.
                  changes &&
                    (problem === "time is up" ||
                      (problem !== undefined && stdout !== "")) &&
                    "Proxmox can still be at work, so look at the guest before you try again",
                ]
                  .filter(Boolean)
                  .join(": ") || "pvesh failed",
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
  template: optional(Flag),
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

/** Find the snapshot with this name, before a change that nobody can undo. */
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

/** Make a function that finds one guest of the cluster, and gives what you can do with it. */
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
    const { vmid: id, name = String(id), node, type, template } = found;
    const path = `/nodes/${node}/${type}/${id}`;
    const kind = type === "lxc" ? ("container" as const) : ("vm" as const);

    return {
      guest: { id, name, node, kind },
      status: ask(
        `ask get ${path}/status/current --output-format json`,
        Status,
      ).pipe(Effect.map(({ status }) => status)),
      /** Do something to it, wait until Proxmox is done, and give its state. */
      change: Effect.fnUntraced(function* (change: Change) {
        const failed = (reason: string) =>
          ProxmoxFailed.make({ address: host.address, reason });
        if (isYes(template)) {
          return yield* failed(`${name} is a template`);
        }
        const done = yield* ask(changeScript({ node, path }, change), Changed, {
          changes: true,
        });
        return yield* outcomeOf(done, name, change).pipe(
          Effect.mapError(failed),
        );
      }),
      /** Oldest first. */
      snapshots: ask(
        `ask get ${path}/snapshot --output-format json`,
        Snapshots,
      ).pipe(
        Effect.map((all) =>
          all
            // `current` is not a snapshot, but the guest as it is now.
            .filter((one) => one.name !== "current")
            .toSorted((a, b) => (a.snaptime ?? 0) - (b.snaptime ?? 0))
            .map(({ snaptime, vmstate, description, ...one }) => ({
              ...one,
              ...(!snaptime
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
