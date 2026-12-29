import { Schema } from "effect";
import type { Effect } from "effect";
import type { Ended } from "suco/commands";

export type OsPlatform = "linux" | "darwin";

export type LingerState = "enabled" | "disabled" | "unknown" | "not_applicable";

export const SYSTEMD_UNIT_NAME = "suco-daemon.service";
export const SYSTEMD_MARKER = "# Managed by suco-daemon";
export const LAUNCHD_LABEL = "suco.daemon";
export const LAUNCHD_PLIST_NAME = `${LAUNCHD_LABEL}.plist`;
export const LAUNCHD_MARKER = "<!-- Managed by suco-daemon -->";
const PRIVATE_UMASK_OCTAL = "0077";
const PRIVATE_UMASK_DECIMAL = 63;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;

export class OsServiceError extends Schema.TaggedError<OsServiceError>()(
  "OsServiceError",
  {
    platform: Schema.String,
    operation: Schema.String,
    reason: Schema.String,
    command: Schema.optionalKey(Schema.String),
  },
) {
  override get message() {
    return this.reason;
  }
}

export interface OsServiceOptions {
  readonly platform?: string | undefined;
  readonly home?: string | undefined;
  readonly xdgConfigHome?: string | undefined;
  readonly user?: string | undefined;
  readonly environment?: Readonly<Record<string, string>> | undefined;
}

export interface OsServiceResult {
  readonly changed: boolean;
  readonly path: string;
  readonly logPath?: string | undefined;
}

export interface OsServiceStatus {
  readonly platform: OsPlatform;
  readonly label: string;
  readonly path: string;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly running: boolean;
  readonly linger: LingerState;
  readonly pid?: number | undefined;
  readonly lastExitCode?: number | undefined;
  readonly state?: string | undefined;
  readonly logPath?: string | undefined;
}

export interface OsServiceManager {
  readonly platform: OsPlatform;
  readonly label: string;
  readonly path: string;
  readonly install: (
    command: ReadonlyArray<string>,
  ) => Effect.Effect<OsServiceResult, OsServiceError>;
  readonly start: Effect.Effect<OsServiceResult, OsServiceError>;
  readonly stop: Effect.Effect<OsServiceResult, OsServiceError>;
  readonly remove: Effect.Effect<OsServiceResult, OsServiceError>;
  readonly status: Effect.Effect<OsServiceStatus, OsServiceError>;
}

export type ExecuteFn = (
  command: string,
  args: ReadonlyArray<string>,
) => Effect.Effect<
  Ended,
  { readonly command: string; readonly reason: string }
>;

export interface DaemonCommandOptions {
  readonly executable: string;
  readonly entrypoint?: string | undefined;
  readonly configPath?: string | undefined;
  readonly socketPath?: string | undefined;
}

export const osError = (
  platform: string,
  operation: string,
  reason: string,
  command?: string,
): OsServiceError =>
  OsServiceError.make({
    platform,
    operation,
    reason,
    ...(command === undefined ? {} : { command }),
  });

/** Build argv for either a compiled `suco` binary or `bun <main.ts>`. */
export const buildDaemonCommand = (
  options: DaemonCommandOptions,
): ReadonlyArray<string> => [
  options.executable,
  ...(options.entrypoint === undefined ? [] : [options.entrypoint]),
  "daemon",
  "run",
  ...(options.configPath === undefined ? [] : ["--config", options.configPath]),
  ...(options.socketPath === undefined ? [] : ["--socket", options.socketPath]),
];

/** Escape one argument for systemd `ExecStart=` values (doubles `$` to prevent env expansion). */
export const escapeSystemdArg = (value: string): string => {
  const escaped = value
    .replaceAll("%", "%%")
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("$", () => "$$");
  return `"${escaped}"`;
};

/** Escape one `KEY=VALUE` entry for systemd `Environment=` (does not double `$`). */
export const escapeSystemdEnv = (value: string): string => {
  const escaped = value
    .replaceAll("%", "%%")
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"');
  return `"${escaped}"`;
};

/** Escape XML text content for a macOS launchd plist. */
export const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

export const validateCommand = (
  platform: OsPlatform,
  operation: string,
  command: ReadonlyArray<string>,
): OsServiceError | undefined => {
  const [program] = command;
  if (program === undefined || program.length === 0) {
    return osError(platform, operation, "Daemon command must not be empty");
  }
  if (!program.startsWith("/")) {
    return osError(
      platform,
      operation,
      `Daemon executable must be an absolute path: ${program}`,
    );
  }
  for (const arg of command) {
    if (arg.includes("\0") || arg.includes("\n") || arg.includes("\r")) {
      return osError(
        platform,
        operation,
        "Daemon command arguments must not contain NUL or newline characters",
      );
    }
  }
  return undefined;
};

export const validateEnvironment = (
  platform: OsPlatform,
  operation: string,
  environment: Readonly<Record<string, string>> | undefined,
): OsServiceError | undefined => {
  if (environment === undefined) {
    return undefined;
  }
  for (const [key, value] of Object.entries(environment)) {
    if (!ENV_KEY_PATTERN.test(key)) {
      return osError(
        platform,
        operation,
        `Invalid environment variable name: ${key}`,
      );
    }
    if (value.includes("\0") || value.includes("\n") || value.includes("\r")) {
      return osError(
        platform,
        operation,
        `Environment variable ${key} must not contain NUL or newline characters`,
      );
    }
  }
  return undefined;
};

export const renderSystemdUnit = (
  command: ReadonlyArray<string>,
  environment?: Readonly<Record<string, string>>,
): string => {
  const execStart = command.map(escapeSystemdArg).join(" ");
  const envLines =
    environment === undefined
      ? []
      : Object.entries(environment)
          .toSorted(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `Environment=${escapeSystemdEnv(`${k}=${v}`)}`);
  return [
    SYSTEMD_MARKER,
    "[Unit]",
    "Description=Suco event daemon",
    "After=default.target",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${execStart}`,
    ...envLines,
    "Restart=on-failure",
    "RestartSec=5",
    `UMask=${PRIVATE_UMASK_OCTAL}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
};

export const renderLaunchdPlist = (
  command: ReadonlyArray<string>,
  logPath: string,
  environment?: Readonly<Record<string, string>>,
): string => {
  const args = command
    .map((arg) => `    <string>${escapeXml(arg)}</string>`)
    .join("\n");
  const envEntries =
    environment === undefined ? [] : Object.entries(environment);
  const envBlock =
    envEntries.length === 0
      ? []
      : [
          "  <key>EnvironmentVariables</key>",
          "  <dict>",
          ...envEntries
            .toSorted(([a], [b]) => a.localeCompare(b))
            .flatMap(([k, v]) => [
              `    <key>${escapeXml(k)}</key>`,
              `    <string>${escapeXml(v)}</string>`,
            ]),
          "  </dict>",
        ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    LAUNCHD_MARKER,
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  <string>${escapeXml(LAUNCHD_LABEL)}</string>`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    args,
    "  </array>",
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <dict>",
    "    <key>SuccessfulExit</key>",
    "    <false/>",
    "  </dict>",
    "  <key>Umask</key>",
    `  <integer>${String(PRIVATE_UMASK_DECIMAL)}</integer>`,
    "  <key>StandardOutPath</key>",
    `  <string>${escapeXml(logPath)}</string>`,
    "  <key>StandardErrorPath</key>",
    `  <string>${escapeXml(logPath)}</string>`,
    ...envBlock,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
};

export const isManagedSystemdUnit = (content: string): boolean =>
  content.startsWith(`${SYSTEMD_MARKER}\n`);

export const isManagedLaunchdPlist = (content: string): boolean =>
  content.includes(`${LAUNCHD_MARKER}\n`);

export const formatCommandFailure = (
  command: string,
  args: ReadonlyArray<string>,
  exitCode: number,
  stdout: string,
  stderr: string,
): string => {
  const detail =
    `${stderr}\n${stdout}`.trim() || `Exit code ${String(exitCode)}`;
  return `${[command, ...args].join(" ")} failed: ${detail}`;
};
