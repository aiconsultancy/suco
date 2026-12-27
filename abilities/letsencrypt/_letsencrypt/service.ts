import { X509Certificate } from "node:crypto";
import { homedir } from "node:os";
import { Config, DateTime, Duration, Effect, FileSystem, Path } from "effect";
import { failed } from "./schemas.ts";

/**
 * What only the user decides, and no input: where the private keys are, and who gets the key of the
 * DNS and the account.
 */
export const readSettings = Effect.gen(function* () {
  const paths = yield* Path.Path;
  // The same as `homedir()`, but a test can set it.
  const home = yield* Config.String(
    paths.sep === "/" ? "HOME" : "USERPROFILE",
  ).pipe(Config.withDefault(homedir()));
  const { folder, ...settings } = yield* Config.all({
    folder: Config.String("LETSENCRYPT_FOLDER").pipe(
      Config.withDefault(paths.join(home, ".letsencrypt")),
    ),
    dns: Config.String("LETSENCRYPT_DNS").pipe(Config.option),
    server: Config.String("LETSENCRYPT_URL").pipe(Config.option),
  });
  return {
    ...settings,
    // Without a shell, nobody replaces the `~` in it.
    folder: paths.isAbsolute(folder)
      ? Effect.succeed(folder)
      : failed(`LETSENCRYPT_FOLDER must be an absolute path: ${folder}`),
  };
});

const namesOf = ({ subjectAltName = "", subject }: X509Certificate) => {
  const names = subjectAltName
    .split(", ")
    .flatMap((name) => /^(?:DNS|IP Address):(.+)$/u.exec(name)?.[1] ?? []);
  // An old one, or one that somebody made, can have only this name.
  const [, common] = /^CN=(.+)$/mu.exec(subject) ?? [];
  return names.length > 0 || common === undefined ? names : [common];
};

/** Each certificate in a PEM file, without a key that is there too. Without one, it can be DER. */
const partsOf = (bytes: Uint8Array) => {
  const [first = bytes, ...others] = Buffer.from(bytes)
    .toString("latin1")
    .split(/(?=-----BEGIN )/u)
    .filter((part) => part.startsWith("-----BEGIN CERTIFICATE-----"));
  return [first, ...others] as const;
};

/** Make a function that reads all certificates in a file. The first is that of the server. */
export const makeReader = Effect.map(FileSystem.FileSystem, (fs) =>
  Effect.fnUntraced(
    function* (file: string) {
      const { size } = yield* fs.stat(file);
      if (size > 1_000_000n) {
        return yield* failed(`${file} has more than 1 MB, so it was not read`);
      }
      const [first, ...others] = partsOf(yield* fs.readFile(file));
      const now = yield* DateTime.now;
      const read = (part: string | Uint8Array) => {
        const x509 = new X509Certificate(part);
        const ends = DateTime.makeUnsafe(x509.validToDate);
        const left = DateTime.distance(now, ends);
        return {
          file,
          names: namesOf(x509),
          issuer: x509.issuer.replaceAll("\n", ", "),
          ends: DateTime.formatIso(ends),
          daysLeft: Math.floor(Duration.toDays(left)),
          fingerprint: x509.fingerprint256,
          // `openssl` also marks one so that somebody made for a server. That has the name of one.
          isOfAuthority:
            x509.ca &&
            !/(?:DNS|IP Address):|^CN=\S+\.\S+$/mu.test(
              `${x509.subjectAltName ?? ""}\n${x509.subject}`,
            ),
        };
      };
      return yield* Effect.try({
        try: () => [read(first), ...others.map(read)] as const,
        catch: () => failed(`${file} has no certificate, or a broken one`),
      });
    },
    Effect.catchTag("PlatformError", ({ message }) => failed(message)),
  ),
);
