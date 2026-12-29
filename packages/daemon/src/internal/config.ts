import { Array, Effect, Schema, SchemaIssue } from "effect";
import { Jsonc, Yaml } from "effect/encoding";
import { DaemonConfig } from "../schemas.ts";

/** Supported daemon configuration file formats. */
export type ConfigFormat = "yaml" | "jsonc";

/** Daemon configuration failed to parse or failed strict schema validation. */
export class DaemonConfigInvalid extends Schema.TaggedError<DaemonConfigInvalid>()(
  "DaemonConfigInvalid",
  {
    problems: Schema.NonEmptyArray(Schema.String),
  },
) {}

const PARSE = {
  yaml: Yaml.parse,
  jsonc: (text: string) => Jsonc.parse(text, { allowTrailingComma: true }),
};

const decodeConfig = Schema.decodeUnknownEffect(DaemonConfig, {
  onExcessProperty: "error",
  errors: "all",
});

const formatIssue = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => {
    if (issue._tag === "UnexpectedKey") {
      return "unknown property";
    }
    return issue._tag === "MissingKey"
      ? "missing required property"
      : SchemaIssue.defaultLeafHook(issue);
  },
});

const placeOf = (path: ReadonlyArray<unknown>) =>
  path
    .map((key) => (typeof key === "number" ? `[${key}]` : `.${String(key)}`))
    .join("")
    .replace(/^\./u, "");

const problemsIn = (issue: SchemaIssue.Issue) => {
  const problems = formatIssue(issue).issues.map(({ path = [], message }) =>
    path.length === 0 ? message : `${placeOf(path)}: ${message}`,
  );
  return Array.isArrayNonEmpty(problems)
    ? problems
    : Array.of(SchemaIssue.makeFormatterDefault()(issue));
};

/** Infer configuration format from a file path extension. */
export const formatOfPath = (
  filePath: string,
): Effect.Effect<ConfigFormat, DaemonConfigInvalid> => {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) {
    return Effect.succeed("yaml");
  }
  if (lower.endsWith(".jsonc") || lower.endsWith(".json")) {
    return Effect.succeed("jsonc");
  }
  return Effect.fail(
    DaemonConfigInvalid.make({
      problems: [
        `Unsupported daemon config extension for "${filePath}". Use .yaml, .yml, .jsonc, or .json.`,
      ],
    }),
  );
};

/** Check cross-field invariants that require looking across `services` and `triggers`. */
const checkReferences = (config: DaemonConfig): Array<string> => {
  const services = config.services ?? {};
  const triggers = config.triggers ?? {};
  const problems: Array<string> = [];
  for (const [name, trigger] of Object.entries(triggers)) {
    if (!Object.hasOwn(services, trigger.service)) {
      problems.push(
        `triggers.${name}.service: unknown service instance "${trigger.service}"`,
      );
    }
    if (trigger.project !== undefined && !trigger.project.startsWith("/")) {
      problems.push(
        `triggers.${name}.project: expected an absolute path, got "${trigger.project}"`,
      );
    }
  }
  return problems;
};

/**
 * Parse and strictly validate daemon configuration text (`yaml` or `jsonc`).
 * Rejects excess properties, invalid names, and unknown service references.
 */
export const parseDaemonConfig = (
  text: string,
  format: ConfigFormat,
): Effect.Effect<DaemonConfig, DaemonConfigInvalid> =>
  Effect.fromResult(PARSE[format](text)).pipe(
    Effect.mapError(({ message }) =>
      DaemonConfigInvalid.make({ problems: [message] }),
    ),
    Effect.flatMap((data) =>
      decodeConfig(data).pipe(
        Effect.mapError(({ issue }) =>
          DaemonConfigInvalid.make({ problems: problemsIn(issue) }),
        ),
      ),
    ),
    Effect.flatMap((config) => {
      const problems = checkReferences(config);
      return Array.isArrayNonEmpty(problems)
        ? Effect.fail(DaemonConfigInvalid.make({ problems }))
        : Effect.succeed(config);
    }),
  );

const normalizeJson = (value: Schema.Json): Schema.Json => {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (globalThis.Array.isArray(value)) {
    return value.map(normalizeJson);
  }
  const entries = Object.entries(value)
    .filter((entry): entry is [string, Schema.Json] => entry[1] !== undefined)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => [k, normalizeJson(v)] as const);
  return Object.fromEntries(entries);
};

const encodeCanonicalJson = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Json),
);

/** Produce canonical JSON string for deterministic config comparison during hot reload. */
export const canonicalJson = (
  value: Schema.Json,
): Effect.Effect<string, Schema.SchemaError> =>
  encodeCanonicalJson(normalizeJson(value));
