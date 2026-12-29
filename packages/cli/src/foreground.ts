import { Context, Data, Deferred, Effect, Layer, RcMap } from "effect";
import { SecureRandom } from "effect/crypto";
import { Catalogue } from "suco/catalogue";
import {
  DaemonConfigSource,
  type DaemonPaths,
  DaemonServiceLoader,
  DaemonServiceLoadFailed,
  DaemonTargetResolver,
  DaemonTargetUnavailable,
  type GenerationTargets,
  type IpcHandler,
  type LoadedEventService,
  makeDaemonRuntime,
  makeIpcHandler,
  startIpcServer,
} from "suco/daemon";
import {
  loadService,
  matchesTrustedRevision,
  serviceDigest,
  type TrustedRevision,
} from "suco/library";
import {
  EventServiceFailed,
  type EventServiceImplementation,
} from "suco/services";
import { projectAbilitiesAt, provided } from "./abilities.ts";
import { daemonCatalogue, type hostLayer } from "./layer.ts";

type Host = Layer.Success<typeof hostLayer>;

const resolver = (host: Context.Context<Host>) =>
  DaemonTargetResolver.of({
    prepare: Effect.fnUntraced(function* (projects) {
      const catalogues = new Map<string | undefined, Catalogue["Service"]>();
      const revisions = new Map<string, Map<string, TrustedRevision>>();
      for (const project of new Set([undefined, ...projects])) {
        const revision = new Map<string, TrustedRevision>();
        const context = yield* Layer.build(
          daemonCatalogue(project, revision),
        ).pipe(
          Effect.provideContext(host),
          Effect.mapError(() =>
            DaemonTargetUnavailable.make({
              trigger: "",
              target: "",
              reason: "Cannot load the ability catalogue",
            }),
          ),
        );
        catalogues.set(project, Context.get(context, Catalogue));
        if (project !== undefined) {
          revisions.set(project, revision);
        }
      }
      const verifyTrust: GenerationTargets["verifyTrust"] = (
        trigger,
        target,
        project,
      ) => {
        const denied = DaemonTargetUnavailable.make({
          trigger,
          target,
          project,
          reason: "Project ability is missing, changed or untrusted",
        });
        return projectAbilitiesAt(project).pipe(
          Effect.flatMap((location) =>
            matchesTrustedRevision(
              location,
              target,
              revisions.get(project)?.get(target),
            ),
          ),
          Effect.provideContext(host),
          Effect.mapError(() => denied),
          Effect.flatMap((matches) =>
            matches ? Effect.void : Effect.fail(denied),
          ),
        );
      };
      return {
        verifyTrust,
        resolve: Effect.fnUntraced(function* (
          trigger: string,
          target: string,
          project?: string,
        ) {
          const catalogue = catalogues.get(project);
          const missing = DaemonTargetUnavailable.make({
            trigger,
            target,
            reason: "Ability unavailable",
          });
          if (!catalogue) {
            return yield* missing;
          }
          if (project !== undefined) {
            yield* verifyTrust(trigger, target, project);
            if (
              catalogues
                .get(undefined)
                ?.abilities.some((a) => a.contract.name === target)
            ) {
              return yield* missing;
            }
          }
          return yield* catalogue
            .get(target)
            .pipe(Effect.mapError(() => missing));
        }),
      } satisfies GenerationTargets;
    }),
  });

/** External failures can carry secrets. Report only the configured service. */
const external = <E>(
  service: EventServiceImplementation<E>,
): LoadedEventService["implementation"] => ({
  ...service,
  start: (config, runtime) =>
    service.start(config, runtime).pipe(
      Effect.mapError(() =>
        EventServiceFailed.make({
          service: service.contract.name,
          reason: "Service startup failed",
        }),
      ),
    ),
});

class ServiceRevision extends Data.Class<{
  readonly name: string;
  readonly digest: string;
}> {}

export const foreground = Effect.fnUntraced(function* (
  paths: DaemonPaths,
  socketPath: string,
) {
  const host = yield* Effect.context<Host>();
  // A replacement generation retains unchanged module trees before the old
  // generation releases them. Rejected candidates release their copies too.
  const snapshots = yield* RcMap.make({
    lookup: Effect.fnUntraced(function* ({ name, digest }: ServiceRevision) {
      const loaded = yield* loadService({
        name,
        servicesDir: paths.servicesDir,
        provided,
      });
      if (loaded.digest !== digest) {
        return yield* DaemonServiceLoadFailed.make({
          service: name,
          reason: "Service changed while loading",
        });
      }
      return { implementation: external(loaded.service), digest };
    }),
  });
  const services = DaemonServiceLoader.layerWithExternal((name) =>
    serviceDigest({ servicesDir: paths.servicesDir, name }).pipe(
      Effect.provideContext(host),
      Effect.flatMap((digest) =>
        RcMap.get(snapshots, new ServiceRevision({ name, digest })),
      ),
      Effect.mapError(() =>
        DaemonServiceLoadFailed.make({
          service: name,
          reason: "Could not load the installed service",
        }),
      ),
    ),
  );
  const done = yield* Deferred.make<void>();
  // Claim the socket before importing user code or starting any listener.
  const ready = yield* Deferred.make<IpcHandler>();
  yield* startIpcServer({
    socketPath,
    handler: (request) =>
      Deferred.await(ready).pipe(Effect.flatMap((handle) => handle(request))),
  });
  const dependencies = yield* Layer.build(
    Layer.mergeAll(
      DaemonConfigSource.layerFile(paths.configPath),
      services,
      host.pipe(resolver, Layer.succeed(DaemonTargetResolver)),
      SecureRandom.layerWebCrypto,
    ),
  );
  const runtime = yield* makeDaemonRuntime().pipe(
    Effect.provideContext(dependencies),
  );
  yield* Deferred.succeed(
    ready,
    makeIpcHandler(runtime, {
      onStop: Deferred.succeed(done, undefined).pipe(Effect.asVoid),
    }),
  );
  yield* Deferred.await(done);
  return { stopped: true };
}, Effect.scoped);
