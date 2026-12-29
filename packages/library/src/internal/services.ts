import { Effect, FileSystem, Option, Path, Predicate, Schema } from "effect";
import {
  type EventServiceImplementation,
  isEventServiceImplementation,
  ServiceName,
} from "suco/services";
import { ServiceNotAdded, ServiceNotLoaded } from "../errors.ts";
import { checkedEntries } from "./add.ts";
import { checkOut, parseSource } from "./git.ts";
import { importFile, type Provided, provideModules } from "./modules.ts";
import { directoriesIn } from "./offer.ts";
import { digestOf, readOrigin, writeOrigin } from "./origin.ts";

const PATIENCE = "5 seconds";
const SERVICE_FILE = "service.ts";
const SERVICES_DIR = "services";
const RESERVED_SERVICE = "cron";

const isServiceName = Schema.is(ServiceName);

/** Metadata for a discovered event service type without executing its code. */
export interface DiscoveredService {
  readonly name: string;
  readonly origin: string;
  readonly folder?: string;
}

/** Result of loading an external event service module. */
export interface LoadedService {
  readonly name: string;
  readonly folder: string;
  readonly digest: string;
  readonly service: EventServiceImplementation;
}

/** Result of installing one external event service into the services directory. */
export interface AddedService {
  readonly name: string;
  readonly repository: string;
  readonly commit?: string;
  readonly destination: string;
}

const isInside = (paths: Path.Path, root: string, target: string) => {
  const rel = paths.relative(root, target);
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith(`..${paths.sep}`) &&
    !paths.isAbsolute(rel)
  );
};

const servicePaths = (
  files: ReadonlySet<string>,
  places: ReadonlyArray<string>,
) => {
  for (const place of places) {
    const prefix = place === "." ? "" : `${place}/`;
    const folders = new Set<string>();
    for (const file of files) {
      if (!file.startsWith(prefix)) {
        continue;
      }
      const [name = "", entry, deeper] = file.slice(prefix.length).split("/");
      if (
        deeper === undefined &&
        entry === SERVICE_FILE &&
        isServiceName(name)
      ) {
        folders.add(`${prefix}${name}`);
      }
    }
    if (folders.size > 0) {
      return { prefix, folders };
    }
  }
  return { prefix: "", folders: new Set<string>() };
};

const originLabel = Effect.fnUntraced(function* (folder: string) {
  const origin = yield* readOrigin(folder).pipe(Effect.option);
  return Option.match(origin, {
    onNone: () => "local",
    onSome: ({ repository, commit }) =>
      commit === undefined ? repository : `${repository}#${commit}`,
  });
});

const checkServiceName = (name: string, source: string) => {
  if (!isServiceName(name)) {
    return ServiceNotAdded.make({
      source,
      reason: `Service name "${String(name)}" must match lowercase kebab-case (max 64 characters)`,
    });
  }
  if (name === RESERVED_SERVICE) {
    return ServiceNotAdded.make({
      source,
      reason: `Service name "${name}" is reserved for the built-in service`,
    });
  }
  return Effect.void;
};

/**
 * List built-in and installed event service types from `directory` without
 * executing any service module.
 */
export const listServices = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const installed = yield* directoriesIn(directory, isServiceName);
  const items: Array<DiscoveredService> = [
    { name: RESERVED_SERVICE, origin: "built-in" },
  ];
  for (const { name, folder } of installed) {
    if (name === RESERVED_SERVICE) {
      continue;
    }
    if (!(yield* fs.exists(paths.join(folder, SERVICE_FILE)))) {
      continue;
    }
    items.push({
      name,
      origin: yield* originLabel(folder),
      folder,
    });
  }
  return items;
});

/**
 * Compute the content digest for the external service `<servicesDir>/<name>`.
 * Fails if the name is invalid/reserved, missing, or contains symlinks.
 */
export const serviceDigest = Effect.fnUntraced(function* (options: {
  readonly servicesDir: string;
  readonly name: string;
}) {
  const { servicesDir, name } = options;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const failed = (reason: string) =>
    ServiceNotLoaded.make({
      folder: paths.join(servicesDir, name),
      reason,
    });
  if (!isServiceName(name)) {
    return yield* failed(`Invalid service name "${String(name)}"`);
  }
  if (name === RESERVED_SERVICE) {
    return yield* failed(
      `Service "${name}" is reserved for the built-in service`,
    );
  }
  const folder = paths.join(servicesDir, name);
  if (!(yield* fs.exists(paths.join(folder, SERVICE_FILE)))) {
    return yield* failed(
      `Service "${name}" has no ${SERVICE_FILE} in ${folder}`,
    );
  }
  const entries = yield* checkedEntries(
    folder,
    failed(`${name} has a link, which Suco does not load`),
  );
  return yield* digestOf(folder, entries).pipe(
    Effect.mapError(({ message }) => failed(message)),
  );
});

/**
 * Load one external event service strictly from `<servicesDir>/<name>/service.ts`.
 * Never falls back to any project folder. Each scoped copy has a fresh module graph.
 */
export const loadService = Effect.fnUntraced(function* (options: {
  readonly servicesDir: string;
  readonly name: string;
  readonly provided: Provided;
}) {
  const { servicesDir, name, provided } = options;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const folder = paths.join(servicesDir, name);
  const failed = (reason: string) => ServiceNotLoaded.make({ folder, reason });

  const digest = yield* serviceDigest({ servicesDir, name });
  const rootReal = yield* fs
    .realPath(servicesDir)
    .pipe(Effect.mapError(({ message }) => failed(message)));
  const folderReal = yield* fs
    .realPath(folder)
    .pipe(Effect.mapError(({ message }) => failed(message)));
  if (!isInside(paths, rootReal, folderReal)) {
    return yield* failed(`Service "${name}" resolves outside ${servicesDir}`);
  }

  const snapshot = yield* fs
    .makeTempDirectoryScoped({ prefix: "suco-service-" })
    .pipe(Effect.mapError(({ message }) => failed(message)));
  const copied = paths.join(snapshot, name);
  yield* fs
    .copy(folder, copied)
    .pipe(Effect.mapError(({ message }) => failed(message)));
  const entries = yield* checkedEntries(
    copied,
    failed(`${name} has a link, which Suco does not load`),
  ).pipe(
    Effect.mapError((error) =>
      error._tag === "ServiceNotLoaded" ? error : failed(error.message),
    ),
  );
  const copiedDigest = yield* digestOf(copied, entries).pipe(
    Effect.mapError(({ message }) => failed(message)),
  );
  if (copiedDigest !== digest) {
    return yield* failed(`Service "${name}" changed while loading`);
  }
  yield* provideModules(provided);
  const specifier = paths.join(copied, SERVICE_FILE);
  const exported = yield* importFile(specifier, failed).pipe(
    Effect.timeoutOrElse({
      duration: PATIENCE,
      orElse: () => failed(`${SERVICE_FILE} did not load in ${PATIENCE}`),
    }),
  );
  const [service, ...others] = Predicate.isObject(exported)
    ? Object.values(exported).filter(isEventServiceImplementation)
    : [];
  if (service === undefined || others.length > 0) {
    return yield* failed(
      `${SERVICE_FILE} must export one event service, made with \`EventService(...).implement(...)\``,
    );
  }
  if (service.contract.name !== name) {
    return yield* failed(
      `Its folder must have the name of the service, ${service.contract.name}`,
    );
  }
  return { name, folder, digest, service } satisfies LoadedService;
});

const findServiceSource = Effect.fnUntraced(function* (
  checkout: string,
  name: string,
  failed: (reason: string) => ServiceNotAdded,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const candidate = paths.join(checkout, SERVICES_DIR, name);
  if (!(yield* fs.exists(paths.join(candidate, SERVICE_FILE)))) {
    return yield* failed(
      `It has no service "${name}" in ${SERVICES_DIR}/${name}/${SERVICE_FILE}`,
    );
  }
  const rootReal = yield* fs.realPath(checkout);
  const candidateReal = yield* fs.realPath(candidate);
  if (!isInside(paths, rootReal, candidateReal)) {
    return yield* failed(
      `Service "${name}" resolves outside its source repository`,
    );
  }
  return candidate;
});

const isLocalSource = (raw: string) =>
  !raw.includes("#") &&
  (raw.startsWith(".") || raw.startsWith("/") || raw.startsWith("file://"));

const checkDestination = Effect.fnUntraced(function* (
  destination: string,
  name: string,
  failed: (reason: string) => ServiceNotAdded,
) {
  const fs = yield* FileSystem.FileSystem;
  if (yield* fs.readLink(destination).pipe(Effect.isSuccess)) {
    return yield* failed(`Destination ${destination} is a link`);
  }
  if (yield* fs.exists(destination)) {
    return yield* failed(
      `Service "${name}" already exists at ${destination}. Remove it first to replace it`,
    );
  }
});

const resolveServiceSource = Effect.fnUntraced(function* (
  source: string,
  name: string,
  failed: (reason: string) => ServiceNotAdded,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  if (isLocalSource(source)) {
    const localPath = source.startsWith("file://")
      ? new URL(source).pathname
      : paths.resolve(source);
    return {
      originRepo: localPath,
      commit: undefined,
      sourceFolder: yield* findServiceSource(localPath, name, failed),
    };
  }
  const parsed = yield* parseSource(source).pipe(
    Effect.mapError((error) => failed(error.reason)),
  );
  if (parsed.name !== undefined) {
    return yield* failed(
      "Use a local path (./path), owner/repo, or a Git URL for services",
    );
  }
  const checkout = yield* fs.makeTempDirectoryScoped({
    prefix: "suco-service-",
  });
  const commit = yield* checkOut(
    parsed.repository,
    parsed.ref ?? "HEAD",
    checkout,
    [`${SERVICES_DIR}/${name}`],
    servicePaths,
  ).pipe(
    Effect.mapError((error) =>
      failed(error._tag === "AbilitiesNotAdded" ? error.reason : error.message),
    ),
  );
  return {
    originRepo: parsed.repository,
    commit,
    sourceFolder: yield* findServiceSource(checkout, name, failed),
  };
});

/**
 * Install one external event service from a local folder or Git repository into
 * `<servicesDir>/<name>/`. Does not execute service code, overwrite existing
 * local changes, or replace built-in `cron`.
 */
export const addService = Effect.fnUntraced(function* (options: {
  readonly source: string;
  readonly name: string;
  readonly servicesDir: string;
}) {
  const { source, name, servicesDir } = options;
  const fs = yield* FileSystem.FileSystem;
  const paths = yield* Path.Path;
  const failed = (reason: string) => ServiceNotAdded.make({ source, reason });

  yield* checkServiceName(name, source);
  const destination = paths.join(servicesDir, name);
  yield* checkDestination(destination, name, failed);

  return yield* Effect.gen(function* () {
    const { originRepo, commit, sourceFolder } = yield* resolveServiceSource(
      source,
      name,
      failed,
    );
    yield* checkedEntries(
      sourceFolder,
      failed(`${name} has a link, which Suco does not copy`),
    );
    yield* fs.makeDirectory(servicesDir, { recursive: true });
    const servicesReal = yield* fs.realPath(servicesDir);
    if (!isInside(paths, servicesReal, paths.join(servicesReal, name))) {
      return yield* failed(
        `Destination ${destination} is outside ${servicesDir}`,
      );
    }

    const stage = yield* fs.makeTempDirectoryScoped({
      directory: servicesDir,
      prefix: ".adding-service-",
    });
    const staged = paths.join(stage, name);
    yield* fs.copy(sourceFolder, staged);
    const stagedEntries = yield* checkedEntries(
      staged,
      failed(`${name} has a link, which Suco does not copy`),
    );
    const digest = yield* digestOf(staged, stagedEntries);
    yield* writeOrigin(staged, {
      repository: originRepo,
      ...(commit === undefined ? {} : { commit }),
      digest,
      imports: {},
    });

    yield* checkDestination(destination, name, failed);
    yield* fs.rename(staged, destination);
    return {
      name,
      repository: originRepo,
      ...(commit === undefined ? {} : { commit }),
      destination,
    } satisfies AddedService;
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", (error) => failed(error.message)),
  );
});
