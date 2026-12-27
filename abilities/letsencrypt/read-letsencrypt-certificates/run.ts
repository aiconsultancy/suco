import { Effect, FileSystem, Path, PathFilter } from "effect";
import { failed, makeReader, readSettings } from "../_letsencrypt/index.ts";
import { ReadLetsencryptCertificates } from "./contract.ts";

/** Such as privkey.pem of certbot, or shop-key.pem and server_key.pem of other programs. */
const KEY = /(?:^|[\\/_.-])(?:priv)?key\d*\.pem$/iu;

const CERTIFICATE = /\.(?:cer|crt|pem)$/iu;

export const ReadLetsencryptCertificatesImplementation =
  ReadLetsencryptCertificates.implement(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const settings = yield* readSettings;
      const readCertificates = yield* makeReader;

      return Effect.fn(function* (input) {
        const folder = paths.resolve(input.folder ?? (yield* settings.folder));
        /** The certificates in it, if it is such a file. It fails if nobody can know that. */
        const look = Effect.fnUntraced(
          function* (name: string) {
            const path = paths.join(folder, name);
            const { type } = yield* fs.stat(path);
            if (type === "Directory") {
              yield* fs.readDirectory(path);
              // Behind a link can be a loop, or all of the disk.
              return (yield* fs.lstat(path)).type === "Directory"
                ? []
                : yield* failed(`${path} is a link to a folder: ask for it`);
            }
            return type === "File" && CERTIFICATE.test(name)
              ? yield* readCertificates(path)
              : [];
          },
          Effect.catchTag("PlatformError", ({ message }) => failed(message)),
          Effect.mapError(({ reason }) => reason),
        );
        const [all, unreadable] = yield* fs.readDirectory(folder).pipe(
          Effect.andThen(
            // oxlint-disable-next-line effecttsgo/unstable-api-usage -- without it, a folder such as .old is left out, and the Effect version is pinned
            fs.glob(PathFilter.select("**", { dot: true }), { root: folder }),
          ),
          Effect.map((names) => names.filter((name) => !KEY.test(name))),
          Effect.flatMap(Effect.partition(look, { concurrency: 8 })),
          Effect.catchTag("PlatformError", ({ message }) => failed(message)),
          Effect.timeoutOrElse({
            duration: "1 minute",
            orElse: () => failed(`${folder} has too many files`),
          }),
        );
        const each = all.flat();
        const certificates = each
          .filter(({ isOfAuthority }) => !isOfAuthority)
          .toSorted((a, b) => a.daysLeft - b.daysLeft);
        return {
          certificates: certificates.slice(0, 200),
          found: certificates.length,
          ofAuthorities: each.length - certificates.length,
          more: certificates.length > 200 || unreadable.length > 200,
          unreadable: unreadable.slice(0, 200),
        };
      });
    }),
  );
