import { Effect, FileSystem, Option, Path, type Scope } from "effect";
import { CommandFailed, makeExecute } from "suco/commands";
import type { HostResult, ScriptOptions, SshHost } from "./schemas.ts";

const TIMEOUT_SECONDS = 300;
const AT_ONCE = 8;
/** How an answer names the computer that Suco runs on. */
const HERE = "this computer";
/** What `ssh` itself gives if it cannot connect, or loses the connection. */
const NO_CONNECTION = 255;
/** The host prints this before the script. Other texts can come first, such as from a `.bashrc`. */
const STARTED = "suco-started\n";
/**
 * The name that `ssh` looks for in the file with the keys, instead of the address of the host. So
 * the port does not matter there.
 */
const ALIAS = "suco-host";

/**
 * The script goes to a file first. Otherwise, a program in it that reads its stdin would read the
 * rest of the script. The shell of the user can be another one than `sh`, and not all shells read
 * `'` and a backslash in the same way, so this text has neither. The path of the file can have a
 * space.
 */
const commandFor = (sudo: boolean) =>
  `sh -c 'f=$(mktemp) && clean() { rm -f "$f"; } && trap clean EXIT && trap "exit 129" HUP INT TERM && cat >"$f" && echo suco-started && ${sudo ? "sudo -n " : ""}sh "$f"'`;

/**
 * Options that the `~/.ssh/config` of the user must not change. `ssh` uses the first value that it
 * gets for an option, and these come first.
 */
const ALWAYS = [
  // Nobody is there to answer a question.
  "BatchMode=yes",
  "ConnectTimeout=10",
  "ForwardAgent=no",
  "ClearAllForwardings=yes",
  "RequestTTY=no",
  "RemoteCommand=none",
];

/** Accept only the keys in `file`, and do not use a connection that is already open. */
const onlyKeysOf = (file: string) => [
  "ControlMaster=no",
  "ControlPath=none",
  "StrictHostKeyChecking=yes",
  `HostKeyAlias=${ALIAS}`,
  `UserKnownHostsFile="${file}"`,
  "GlobalKnownHostsFile=/dev/null",
  "KnownHostsCommand=none",
  "VerifyHostKeyDNS=no",
];

const optionsFor = (host: SshHost, knownHosts: string | undefined) => [
  ...ALWAYS,
  ...(host.user === undefined ? [] : [`User=${host.user}`]),
  ...(host.port === undefined ? [] : [`Port=${String(host.port)}`]),
  ...(host.identityFile === undefined
    ? []
    : [`IdentityFile="${host.identityFile}"`, "IdentitiesOnly=yes"]),
  ...(host.identityAgent === undefined
    ? []
    : [`IdentityAgent="${host.identityAgent}"`]),
  ...(knownHosts === undefined ? [] : onlyKeysOf(knownHosts)),
  ...(host.acceptNewHostKey === true
    ? ["StrictHostKeyChecking=accept-new"]
    : []),
];

/** Make a function that runs a script with a program that gives its last argument to a shell. */
const makeRunScript = Effect.map(
  makeExecute,
  (execute) =>
    (
      name: string,
      [program, ...args]: readonly [string, ...ReadonlyArray<string>],
      {
        script,
        sudo = false,
        okExitCodes = [0],
        timeoutSeconds = TIMEOUT_SECONDS,
      }: ScriptOptions,
    ) =>
      execute(program, [...args, commandFor(sudo)], { stdin: script }).pipe(
        Effect.timeoutOption(`${timeoutSeconds} seconds`),
        Effect.map(
          Option.match({
            onNone: (): typeof HostResult.Type => ({
              name,
              ok: false,
              exitCode: null,
              stdout: "",
              stderr: "",
              problem: "time is up",
            }),
            onSome: ({ exitCode, stdout, stderr }): typeof HostResult.Type => {
              const start = stdout.indexOf(STARTED);
              if (start < 0) {
                return {
                  name,
                  ok: false,
                  exitCode: null,
                  stdout,
                  stderr,
                  problem: "not reached",
                };
              }
              const ended = {
                name,
                stdout: stdout.slice(start + STARTED.length),
                stderr,
              };
              const ok = okExitCodes.includes(exitCode);
              return !ok && program === "ssh" && exitCode === NO_CONNECTION
                ? { ...ended, ok, exitCode: null, problem: "connection lost" }
                : { ...ended, ok, exitCode };
            },
          }),
        ),
      ),
);

/**
 * Make a function that runs a script on a host over SSH. An ability that only reads with it can
 * say so in its own `effect`, which it cannot if it uses the ability `run-on-hosts`.
 */
export const makeRunOnHost = Effect.gen(function* () {
  const runScript = yield* makeRunScript;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;

  const writeKeys = Effect.fnUntraced(function* (keys: ReadonlyArray<string>) {
    const file = paths.join(yield* fs.makeTempDirectoryScoped(), "keys");
    const lines = keys.map((key) => `${ALIAS} ${key}\n`);
    yield* fs.writeFileString(file, lines.join(""));
    return file;
  });

  return Effect.fnUntraced(function* (
    host: SshHost,
    given: ScriptOptions,
  ): Effect.fn.Return<typeof HostResult.Type, CommandFailed, Scope.Scope> {
    const { name, address, hostKeys } = host;
    const knownHosts =
      hostKeys === undefined
        ? undefined
        : yield* writeKeys(hostKeys).pipe(
            Effect.mapError(({ message }) =>
              CommandFailed.make({ command: "ssh", reason: message }),
            ),
          );
    const options = optionsFor(host, knownHosts).flatMap((one) => ["-o", one]);
    return yield* runScript(name, ["ssh", ...options, "--", address], given);
  }, Effect.scoped);
});

interface Question<A> extends ScriptOptions {
  /** Without it, the script runs on this computer. */
  readonly hosts?: ReadonlyArray<SshHost> | undefined;
  /** Get the answer from what the script printed. */
  readonly read: (
    stdout: string,
  ) => Effect.Effect<A, { readonly message: string }>;
}

/**
 * Make a function that runs a script on each host at the same time, or on this computer, and reads
 * the answers. A host that gives none does not stop the others.
 */
export const makeAskHosts = Effect.gen(function* () {
  const runScript = yield* makeRunScript;
  const runOnHost = yield* makeRunOnHost;

  return Effect.fnUntraced(function* <A extends object>({
    hosts,
    read,
    ...given
  }: Question<A>) {
    const results =
      hosts === undefined
        ? [yield* runScript(HERE, ["sh", "-c"], given)]
        : yield* Effect.forEach(hosts, (host) => runOnHost(host, given), {
            concurrency: AT_ONCE,
          });
    const [answered, failed] = yield* Effect.partition(
      results,
      ({ name, ok, exitCode, stdout, stderr, problem }) =>
        (ok
          ? Effect.mapError(
              read(stdout),
              ({ message }) => `Suco cannot read its answer: ${message}`,
            )
          : Effect.fail(
              [problem, stderr.trim() || (problem && stdout.trim())]
                .filter(Boolean)
                .join(": ") || `The script ended with ${String(exitCode)}`,
            )
        ).pipe(
          Effect.mapBoth({
            onSuccess: (answer) => ({ ...answer, name }),
            onFailure: (reason) => ({
              name,
              reason,
              ...(problem === undefined ? {} : { problem }),
            }),
          }),
        ),
    );
    return { hosts: answered, failed };
  });
});
