import { Effect, Option, Record, Redacted, Schema } from "effect";
import { type AbilitySecrets, ifSet, SecretMissing } from "suco";
import { makeExecute } from "suco/commands";
import { hideSecrets } from "suco/hide";

const { Array, fromJsonString, optionalKey, String, Struct } = Schema;

/** Nothing has changed. */
export class ResticFailed extends Schema.TaggedError<ResticFailed>()(
  "ResticFailed",
  { reason: String },
) {}
export const failed = (reason: string) => ResticFailed.make({ reason });
export const errors = [ResticFailed, SecretMissing] as const;

export const secrets = {
  RESTIC_REPOSITORY: "the address of the repository",
  RESTIC_PASSWORD: "the password of the repository",
  RESTIC_PASSWORD_FILE: "or a file that has it",
  RESTIC_PASSWORD_COMMAND: "or a command that prints it",
  RESTIC_REST_PASSWORD: "for a REST server",
  AWS_ACCESS_KEY_ID: "for S3",
  AWS_SECRET_ACCESS_KEY: "for S3",
  AWS_SESSION_TOKEN: "for S3, if the key is only for some time",
  B2_ACCOUNT_ID: "for Backblaze B2",
  B2_ACCOUNT_KEY: "for Backblaze B2",
  AZURE_ACCOUNT_NAME: "for Azure",
  AZURE_ACCOUNT_KEY: "for Azure",
  GOOGLE_APPLICATION_CREDENTIALS: "the file with the key for Google Cloud",
};

export const timeoutSeconds = optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 })).annotate({
    description: "For all of it. Default: 300",
  }),
);
export const inTime = <A, E>(work: Effect.Effect<A, E>, seconds = 300) =>
  Effect.timeoutOrElse(work, {
    duration: `${seconds} seconds`,
    orElse: () =>
      failed(
        `It was not ready in ${seconds} seconds. If the storage does not answer, restic tries again for a long time`,
      ),
  });

export const problem = Schema.NullOr(String).annotate({
  description:
    "What restic could not read. If it is set, something is damaged, and can be missing here",
});
const Said = fromJsonString(
  Struct({
    item: optionalKey(String),
    error: optionalKey(Struct({ message: String })),
    message: optionalKey(String),
  }),
);
/** Some versions and commands of restic write JSON for this, and others text. */
const problemIn = (text: string) => {
  const lines = text.split("\n").map((line) =>
    Option.match(Schema.decodeOption(Said)(line), {
      onNone: () => line,
      onSome: ({ item, error, message }) =>
        [item, error?.message, message?.trim()].filter(Boolean).join(": "),
    }),
  );
  // It tries some things again, and then says the same again.
  const all = [...new Set(lines)].join("\n").trim();
  return hideSecrets(all).slice(0, 2000) || null;
};

/** The oldest one comes first. */
export const Snapshots = fromJsonString(
  Array(
    Struct({
      id: String,
      time: Schema.DateTimeUtcFromString,
      hostname: String,
      paths: Array(String),
      summary: optionalKey(Struct({ total_bytes_processed: Schema.Finite })),
    }),
  ),
);

/** Make a function that asks restic. It never locks the repository, so it cannot stop a backup. */
export const makeRestic = Effect.map(makeExecute, (execute) =>
  Effect.fnUntraced(function* <A>(
    given: AbilitySecrets<typeof secrets>,
    args: ReadonlyArray<string>,
    Reply: Schema.Codec<A, string>,
    ok: ReadonlyArray<number> = [0],
  ) {
    yield* given.RESTIC_REPOSITORY;
    const env = yield* Effect.all(
      Record.map(given, (secret) =>
        secret.pipe(
          ifSet,
          Effect.map((value) =>
            Option.isSome(value) ? Redacted.value(value.value) : undefined,
          ),
        ),
      ),
    );
    const { exitCode, stdout, stderr } = yield* execute(
      "restic",
      ["--json", "--quiet", "--no-lock", ...args],
      // With this variable, restic leaves out all other hosts, and does not say so.
      { env: { ...env, RESTIC_HOST: undefined } },
    ).pipe(
      Effect.mapError(({ reason }) =>
        failed(
          reason.startsWith("NotFound")
            ? "restic is not installed. Install version 0.18 or newer"
            : reason,
        ),
      ),
    );
    // `find` writes what is damaged before its JSON.
    const start = Math.max(0, stdout.search(/^[[{]/mu));
    const said = problemIn(`${stdout.slice(0, start)}\n${stderr}`);
    if (!ok.includes(exitCode)) {
      return yield* failed(said ?? `restic ended with ${exitCode}`);
    }
    const reply = yield* Schema.decodeEffect(Reply)(stdout.slice(start)).pipe(
      Effect.mapError(({ message }) =>
        failed(
          said ??
            `Suco cannot read the answer. It needs restic 0.18 or newer: ${message}`,
        ),
      ),
    );
    return { exitCode, reply, problem: said };
  }),
);
