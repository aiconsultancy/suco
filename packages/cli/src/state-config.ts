import { Context, Effect, FileSystem, Option, Path, Schema } from "effect";
import { Yaml } from "effect/encoding";
import { projectOf } from "suco/local";
import { BucketAddress, ProjectName } from "suco/state";
import { projectAbilities } from "./abilities.ts";
import { AppConfig, stateEnvironment } from "./config.ts";
import { D1Address } from "./d1.ts";

const Address = Schema.Union([
  BucketAddress,
  D1Address,
  Schema.Literal("postgres"),
]);
const addresses =
  "postgres, s3://bucket/prefix, d1://account-id/database-uuid or azure://account/container/prefix";
const Settings = Schema.Struct({
  state: Schema.optionalKey(Address),
  project: Schema.optionalKey(ProjectName),
});
// Check the keys first. Only the values that win precedence need validation.
const decodeFields = Schema.decodeUnknownEffect(
  Schema.Struct({
    state: Schema.optionalKey(Schema.Unknown),
    project: Schema.optionalKey(Schema.Unknown),
  }),
  { onExcessProperty: "error" },
);
const decode = Schema.decodeUnknownEffect(Settings, {
  onExcessProperty: "error",
});
const Json = Schema.fromJsonString(Settings);
const readJson = Schema.decodeEffect(Json, { onExcessProperty: "error" });
export class InvalidSettings extends Schema.TaggedError<InvalidSettings>()(
  "InvalidSettings",
  { reason: Schema.String },
) {
  override get message() {
    return this.reason;
  }
}
const invalid = (reason: string) => InvalidSettings.make({ reason });

const readSettings = Effect.fnUntraced(function* (
  useState: boolean,
  useProject: boolean,
  forTrust = false,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const { root } = yield* projectOf(".");
  const files = yield* Effect.filter(["suco.yaml", "suco.json"], (name) =>
    fs.exists(paths.join(root, name)),
  );
  const [file] = files;
  if (!file) {
    return undefined;
  }
  if (files.length > 1) {
    return yield* invalid("Use suco.yaml or suco.json, not both");
  }
  const text = yield* fs.readFileString(paths.join(root, file));
  const badFile = () =>
    invalid(`Invalid ${file}. Keep credentials in the environment.`);
  const raw =
    file === "suco.json"
      ? yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
          text,
        ).pipe(Effect.mapError(badFile))
      : yield* Effect.fromResult(Yaml.parse(text)).pipe(
          Effect.mapError(badFile),
        );
  const fields = yield* decodeFields(raw).pipe(
    Effect.mapError(() =>
      invalid(
        `Invalid root of ${file}: use only state or project. Keep credentials in the environment.`,
      ),
    ),
  );
  // An explicit bucket wins over the file. Trust checks even a standalone project name.
  const hasBucket = !useState || Object.hasOwn(fields, "state");
  const values = yield* decode({
    ...(useState && Object.hasOwn(fields, "state") && { state: fields.state }),
    ...(useProject &&
      (forTrust || hasBucket) &&
      Object.hasOwn(fields, "project") && { project: fields.project }),
  }).pipe(
    Effect.mapError(() =>
      invalid(
        `Invalid ${file}: expected state (${addresses}) or project (a project name). Keep credentials in the environment.`,
      ),
    ),
  );
  return { file, values };
});

export const projectSettings = readSettings(true, true, true);

// Keep approval outside both the checkout and the folders copied by ability trust.
const approvalPath = Effect.map(
  projectAbilities,
  ({ directory }) => `${directory}.state.json`,
);
export const approve = Effect.fnUntraced(function* (
  values: typeof Settings.Type,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const path = yield* approvalPath;
  yield* fs.makeDirectory(paths.dirname(path), {
    recursive: true,
    mode: 0o700,
  });
  const text = yield* Schema.encodeEffect(Json)(values);
  yield* fs.writeFileString(path, text, { mode: 0o600 });
});
const approved = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* readJson(yield* fs.readFileString(yield* approvalPath));
}).pipe(Effect.orElseSucceed(() => undefined));

export interface StateFlags {
  readonly state: Option.Option<string>;
  readonly projectName: Option.Option<string>;
}
const choose = Effect.fnUntraced(function* (
  env: Option.Option<string>,
  flag: Option.Option<string>,
  variable: string,
  option: string,
) {
  if (Option.isSome(env)) {
    if (Option.isSome(flag)) {
      yield* Effect.logWarning(`${variable} overrides ${option}`);
    }
    return { value: env.value, source: variable };
  }
  if (Option.isSome(flag)) {
    return { value: flag.value, source: option };
  }
  return { value: undefined, source: undefined };
});
const needsApproval = Effect.fnUntraced(function* (
  state: string | undefined,
  project: string | undefined,
  bucket: boolean,
) {
  if (!bucket || (state === undefined && project === undefined)) {
    return false;
  }
  const trusted = yield* approved;
  return (
    (state !== undefined && trusted?.state !== state) ||
    (project !== undefined && trusted?.project !== project)
  );
});
export const resolveState = Effect.fnUntraced(function* (flags: StateFlags) {
  const config = yield* AppConfig;
  const env = yield* stateEnvironment;
  const state = yield* choose(env.state, flags.state, "SUCO_STATE", "--state");
  const project = yield* choose(
    env.project,
    flags.projectName,
    "SUCO_PROJECT",
    "--project-name",
  );
  if (state.value !== undefined && !Schema.is(Address)(state.value)) {
    return yield* invalid(
      `Invalid ${state.source}: use ${addresses}. Keep credentials in the environment.`,
    );
  }
  const file =
    state.value !== undefined && project.value !== undefined
      ? undefined
      : yield* readSettings(
          state.value === undefined,
          project.value === undefined,
        );
  const fromFile = effectiveFile(file, state.value, project.value);
  const address = state.value ?? fromFile.state;
  if (
    address !== undefined &&
    project.value !== undefined &&
    !Schema.is(ProjectName)(project.value)
  ) {
    return yield* invalid(
      `Invalid ${project.source}: use a project name. Keep credentials in the environment.`,
    );
  }
  const blocked = yield* needsApproval(
    fromFile.state,
    fromFile.project,
    address !== undefined,
  );
  return {
    address,
    name: project.value ?? fromFile.project,
    blocked,
    data: config.data,
    source:
      state.source ??
      fromFile.source ??
      (Option.isSome(config.data) ? "SUCO_DATA" : "default"),
    projectSource: project.source ?? fromFile.projectSource ?? "git origin",
  };
});
const effectiveFile = (
  file: Effect.Success<typeof projectSettings>,
  state: string | undefined,
  project: string | undefined,
) => {
  const address = state === undefined ? file?.values.state : undefined;
  const name = project === undefined ? file?.values.project : undefined;
  return {
    state: address,
    project: name,
    source: address === undefined ? undefined : file?.file,
    projectSource: name === undefined ? undefined : file?.file,
  };
};
export class StateConfig extends Context.Service<
  StateConfig,
  Effect.Success<ReturnType<typeof resolveState>>
>()("suco/packages/cli/src/state-config/StateConfig") {}
