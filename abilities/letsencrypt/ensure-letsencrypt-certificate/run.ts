import {
  Effect,
  FileSystem,
  Option,
  Path,
  Record,
  Redacted,
  Schema,
} from "effect";
import type { SecretMissing } from "suco";
import { makeExecute } from "suco/commands";
import { failed, makeReader, readSettings } from "../_letsencrypt/index.ts";
import {
  EnsureLetsencryptCertificate,
  LetsencryptUncertain,
} from "./contract.ts";

const PRODUCTION = {
  kind: "production",
  server: "https://acme-v02.api.letsencrypt.org/directory",
} as const;
const STAGING = {
  kind: "staging",
  server: "https://acme-staging-v02.api.letsencrypt.org/directory",
} as const;

/** Where `lego` wants the key of each DNS: https://go-acme.github.io/lego/dns. */
const VARIABLES: Readonly<Record<string, string>> = {
  bunny: "BUNNY_API_KEY",
  cloudflare: "CLOUDFLARE_DNS_API_TOKEN",
  desec: "DESEC_TOKEN",
  digitalocean: "DO_AUTH_TOKEN",
  dnsimple: "DNSIMPLE_OAUTH_TOKEN",
  duckdns: "DUCKDNS_TOKEN",
  gandiv5: "GANDIV5_PERSONAL_ACCESS_TOKEN",
  hetzner: "HETZNER_API_TOKEN",
  linode: "LINODE_TOKEN",
  netlify: "NETLIFY_TOKEN",
  vercel: "VERCEL_API_TOKEN",
  vultr: "VULTR_API_KEY",
};

/** With `--log.format=json`, the last line has this if `lego` fails. */
const Failure = Schema.fromJsonString(Schema.Struct({ error: Schema.String }));
/** Only steps that surely come before the certificate. An error of ACME can also come after it. */
const BEFORE =
  /^(?:registration: |(?:obtain|renew) certificate: (?:could not obtain the certificate for "[^"]*": )?(?:set up client: |resolver: |acme: error: \d+ :: POST :: \S+\/new-order :: ))/u;

const unknown = (reason: string) => LetsencryptUncertain.make({ reason });

export const EnsureLetsencryptCertificateImplementation =
  EnsureLetsencryptCertificate.implement(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const paths = yield* Path.Path;
      const settings = yield* readSettings;
      const readCertificates = yield* makeReader;
      const execute = yield* makeExecute;

      const checkVersion = execute("lego", ["--version"]).pipe(
        Effect.mapError(
          ({ reason }) =>
            `${reason}. Install lego 5: https://go-acme.github.io/lego/installation`,
        ),
        Effect.filterOrFail(
          ({ stdout }) => /version v?(?:[5-9]|\d{2,})\./u.test(stdout),
          ({ stdout }) =>
            `This needs lego 5 or later, and not ${stdout.trim()}`,
        ),
        Effect.mapError(failed),
      );

      /** How Let's Encrypt can see that the names belong to the user. */
      const proofFor = Effect.fnUntraced(function* (
        names: ReadonlyArray<string>,
        webroot: string | undefined,
        token: Effect.Effect<Redacted.Redacted, SecretMissing>,
      ) {
        if (webroot === undefined && Option.isSome(settings.dns)) {
          const dns = settings.dns.value;
          const known = Object.keys(VARIABLES).join(", ");
          const variable = yield* Effect.fromOption(
            Record.get(VARIABLES, dns),
            () => failed(`LETSENCRYPT_DNS is ${dns}. It can be ${known}`),
          );
          const env = { [variable]: Redacted.value(yield* token) };
          return { args: [`--dns=${dns}`], env };
        }
        if (names.some((name) => name.startsWith("*"))) {
          return yield* failed(
            "A name with * needs your DNS: set LETSENCRYPT_DNS, and leave out `webroot`",
          );
        }
        if (webroot === undefined) {
          return { args: ["--http"], env: {} };
        }
        const root = paths.resolve(webroot);
        const { type, mode } = yield* fs
          .stat(root)
          .pipe(Effect.mapError(({ message }) => failed(message)));
        return type === "Directory" && (mode & 0o002) === 0
          ? { args: ["--http", `--http.webroot=${root}`], env: {} }
          : yield* failed(`${root} is no folder, or everybody can write to it`);
      });

      return Effect.fn(function* (
        { names, production = false, webroot },
        { secrets },
      ) {
        const [first] = names;
        const { kind, server } = Option.match(settings.server, {
          onNone: () => (production ? PRODUCTION : STAGING),
          onSome: (own) => ({ kind: "other" as const, server: own }),
        });
        // A test certificate must never replace a real one.
        const folder = paths.join(yield* settings.folder, kind);
        const file = paths.join(
          folder,
          "certificates",
          first.replace("*", "_"),
        );
        const { LETSENCRYPT_DNS_TOKEN: token } = secrets;
        const proof = yield* proofFor(names, webroot, token);
        yield* checkVersion;
        yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 }).pipe(
          // It can be there already, with other rights.
          Effect.andThen(fs.chmod(folder, 0o700)),
          Effect.mapError(({ message }) => failed(message)),
        );
        const before = yield* Effect.option(readCertificates(`${file}.crt`));

        const { exitCode, stdout, stderr } = yield* execute(
          "lego",
          [
            "run",
            "--accept-tos",
            // Without a terminal, it can wait for some minutes before it renews.
            "--no-random-sleep",
            // Without this, it does not see that the names are others now.
            "--force-cert-domains",
            "--log.level=error",
            "--log.format=json",
            `--server=${server}`,
            `--path=${folder}`,
            `--cert.name=${first}`,
            ...names.map((name) => `--domains=${name}`),
            ...proof.args,
          ],
          { folder, env: proof.env },
        ).pipe(
          // It started before, so something has stopped it now.
          Effect.mapError(({ reason }) => unknown(reason)),
          Effect.timeoutOrElse({
            duration: "15 minutes",
            orElse: () => unknown("lego was not ready in 15 minutes"),
          }),
        );
        if (exitCode !== 0) {
          const { error } = yield* Schema.decodeEffect(Failure)(
            stdout.trim().split("\n").at(-1) ?? "",
          ).pipe(
            Effect.orElseSucceed(() => ({
              error: `${stdout}\n${stderr}`.trim(),
            })),
          );
          return yield* BEFORE.test(error) ? failed(error) : unknown(error);
        }

        const [{ fingerprint, ...certificate }] = yield* readCertificates(
          `${file}.crt`,
        ).pipe(Effect.mapError(({ reason }) => unknown(reason)));
        yield* fs
          .chmod(`${file}.key`, 0o600)
          .pipe(Effect.mapError(({ message }) => unknown(message)));
        return {
          ...certificate,
          kind,
          key: `${file}.key`,
          changed:
            Option.isNone(before) ||
            before.value[0].fingerprint !== fingerprint,
        };
      });
    }),
  );
