import { Effect, FileSystem, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { makeAskHosts } from "suco/hosts";
import { copyScript } from "../_ssh/copy.ts";
import { CopyInvalid, CopyToHosts, type File, Status } from "./contract.ts";

const MOST_BYTES = 5 * 1024 * 1024;
const invalid = (reason: string) => CopyInvalid.make({ reason });
const decode = Schema.decodeUnknownEffect(
  Schema.Struct({ status: Status, reason: Schema.StringFromBase64 }).pipe(
    Schema.fromJsonString,
    Schema.Array,
  ),
);

export const CopyToHostsImplementation = CopyToHosts.implement(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const ask = yield* makeAskHosts;

    const prepare = Effect.fnUntraced(
      function* (files: ReadonlyArray<File>) {
        const all = yield* Effect.forEach(files, (file) =>
          Effect.map(fs.stat(file.source), (info) => ({ ...file, info })),
        );
        const other = all.find(({ info }) => info.type !== "File");
        if (other !== undefined) {
          return yield* invalid(
            `${other.source} is not a normal file or a link to one`,
          );
        }
        if (
          all.reduce((sum, { info }) => sum + Number(info.size), 0) > MOST_BYTES
        ) {
          return yield* invalid("The files are more than 5 MB in all");
        }
        return yield* Effect.forEach(all, ({ info, ...file }) =>
          Effect.map(fs.readFile(file.source), (bytes) => ({
            ...file,
            newMode: (info.mode & 0o777).toString(8),
            contents: Base64.encode(bytes),
          })),
        );
      },
      Effect.catchTag("PlatformError", ({ message }) => invalid(message)),
    );

    return Effect.fn(function* ({ files, replace = false, ...given }) {
      return yield* ask({
        ...given,
        script: copyScript(yield* prepare(files), replace),
        read: (stdout) =>
          Effect.map(decode(stdout.split("\n").filter(Boolean)), (replies) => ({
            files: files.map(({ destination }, index) => {
              const { status, reason } = replies[index] ?? {
                status: "failed" as const,
                reason: "The host gave no result for this file",
              };
              return {
                destination,
                status,
                ...(reason === "" ? {} : { reason }),
              };
            }),
          })),
      });
    });
  }),
);
