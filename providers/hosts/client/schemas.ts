import { Schema } from "effect";

/** A host name or IP address. It cannot start with "-", so a program never reads it as an option. */
export const Host = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(/^[A-Za-z0-9:][A-Za-z0-9.:-]*$/u),
);

const about = <S extends Schema.Top>(schema: S, description: string) =>
  Schema.optionalKey(schema.annotate({ description }));

/** A path in an option of `ssh`, between quotes. */
const Path = Schema.String.check(Schema.isPattern(/^[^"\\\r\n\0]+$/u));

/**
 * How to reach a host. For a field that is not here, `ssh` uses the `~/.ssh/config` of the user, or
 * its own default.
 */
export const SshHost = Schema.Struct({
  name: Schema.NonEmptyString.annotate({
    description: "How the result names it",
  }),
  address: Host.annotate({
    description: "Its name, IP address, or alias in ~/.ssh/config",
  }),
  user: about(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u)),
    "The user to log in as",
  ),
  port: about(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
    "The port of SSH",
  ),
  identityFile: about(
    Path,
    "The file with the private key, such as ~/.ssh/id_ed25519. No other key is tried",
  ),
  identityAgent: about(Path, "The socket of the SSH agent that has the key"),
  hostKeys: about(
    Schema.NonEmptyArray(
      Schema.String.check(Schema.isPattern(/^[a-z0-9@.-]+ [A-Za-z0-9+/]+=*$/u)),
    ),
    "The public keys that the host can have, such as `ssh-ed25519 AAAA…`. With any other key, the script does not run",
  ),
  acceptNewHostKey: about(
    Schema.Boolean,
    "Trust the key of a host that this computer does not know yet",
  ),
});
export type SshHost = typeof SshHost.Type;

export const ScriptOptions = Schema.Struct({
  script: Schema.NonEmptyString.annotate({
    description: "The text of the script. It gets no stdin",
  }),
  sudo: about(
    Schema.Boolean,
    "Run it as root, with a sudo that needs no password",
  ),
  okExitCodes: about(
    Schema.NonEmptyArray(Schema.Int),
    "The exit codes that are ok. Default: 0",
  ),
  timeoutSeconds: about(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86_400 })),
    "The most time for each host. Default: 300",
  ),
});
export type ScriptOptions = typeof ScriptOptions.Type;

export const HostResult = Schema.Struct({
  name: Schema.String,
  ok: Schema.Boolean,
  exitCode: Schema.NullOr(Schema.Int).annotate({
    description: "Null if the script did not end",
  }),
  stdout: Schema.String,
  stderr: Schema.String,
  problem: about(
    Schema.Literals(["not reached", "connection lost", "time is up"]),
    "Why it is not known how the script ended. After `not reached`, it did not start. After the others, it can still run on the host. A script that itself ends with 255 also looks like `connection lost`, because `ssh` ends so then",
  ),
});

/** An input for the computers to ask. Without it, an ability asks this computer. */
export const SshHosts = Schema.optionalKey(
  // With `NonEmptyArray`, the tool would describe a host two times.
  Schema.Array(SshHost).check(Schema.isMinLength(1)).annotate({
    description: "Do it on these over SSH, and not on this computer",
  }),
);

/** The output of an ability that asks hosts: `fields` of each host that gave an answer, and the others. */
export const hostsOutput = <F extends Schema.Struct.Fields>(fields: F) => ({
  hosts: Schema.Array(Schema.Struct({ name: Schema.String, ...fields })),
  failed: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      reason: Schema.String,
      problem: HostResult.fields.problem,
    }),
  ).annotate({ description: "The hosts that gave no answer, and why" }),
});
