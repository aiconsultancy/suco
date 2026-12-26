import { Array, Effect, Option, Path, Predicate, Result } from "effect";
import {
  type AbilityImplementation,
  type AbilityKey,
  isImplementation,
  type RunLog,
} from "suco";
import { abilitiesIn, type Workflow, workflowAbility } from "suco/workflows";
import { AbilityNotLoaded } from "../errors.ts";
import { importFile, type Provided, provideModules } from "./modules.ts";
import {
  type AbilityFolder,
  OLD_RUN_FILE,
  RUN_FILE,
  runFileIn,
  workflowIn,
} from "./offer.ts";

const PATIENCE = "5 seconds";

type Loaded = AbilityImplementation<never, AbilityKey<string> | RunLog>;
interface WorkflowFolder extends AbilityFolder {
  readonly workflow: Workflow;
}

/** Get the ability that `folder` has in its code, with the name of the user. */
const loadCode = Effect.fnUntraced(function* ({ name, folder }: AbilityFolder) {
  const paths = yield* Path.Path;
  const failed = (reason: string) => AbilityNotLoaded.make({ folder, reason });
  const file = yield* runFileIn(folder).pipe(
    Effect.map(Option.getOrElse(() => RUN_FILE)),
    Effect.mapError(({ message }) => failed(message)),
  );

  const exported = yield* importFile(paths.join(folder, file), failed).pipe(
    Effect.timeoutOrElse({
      duration: PATIENCE,
      orElse: () => failed(`${file} did not load in ${PATIENCE}`),
    }),
  );
  const [ability, ...others] = Predicate.isObject(exported)
    ? Object.values(exported).filter(isImplementation)
    : [];
  if (ability === undefined || others.length > 0) {
    return yield* failed(
      `${file} must export one ability, made with \`implement\``,
    );
  }
  if (ability.contract.name !== paths.basename(folder)) {
    return yield* failed(
      `Its folder must have the name of the ability, ${ability.contract.name}`,
    );
  }
  if (file === OLD_RUN_FILE) {
    yield* Effect.logWarning(
      `In ${folder}, rename ${OLD_RUN_FILE} to ${RUN_FILE}, and \`.live(\` to \`.implement(\`. A later version of Suco does not read ${OLD_RUN_FILE}`,
    );
  }
  return ability.withName(name);
});

/** Make the ability of a workflow. A name of Suco means its ability, also if one is beside it. */
const loadWorkflow = (
  { name, folder, workflow }: WorkflowFolder,
  beside: (name: string) => Loaded | undefined,
  { abilities }: Provided,
) =>
  workflowAbility(
    name,
    workflow,
    abilitiesIn(workflow).flatMap(
      (used) =>
        abilities.find(({ contract }) => contract.name === used) ??
        // In the file, an ability has no namespace.
        beside(used)?.withName(used) ??
        [],
    ),
  ).pipe(
    Effect.mapError(({ problems }) =>
      AbilityNotLoaded.make({ folder, reason: problems.join("; ") }),
    ),
  );

const workflowOf = (one: AbilityFolder) =>
  workflowIn(one.folder).pipe(
    Effect.map((workflow) => ({ ...one, workflow })),
    Effect.mapError((error) =>
      AbilityNotLoaded.make({
        folder: one.folder,
        reason:
          error._tag === "WorkflowInvalid"
            ? error.problems.join("; ")
            : error.message,
      }),
    ),
  );

/**
 * Load the ability in each of `folders`. This runs their code. A folder that fails does not
 * stop the others.
 */
export const loadFolders = Effect.fnUntraced(function* (
  folders: ReadonlyArray<AbilityFolder>,
  provided: Provided,
) {
  yield* provideModules(provided);
  const paths = yield* Path.Path;
  const results = new Map<string, Result.Result<Loaded, AbilityNotLoaded>>();
  const load = <A extends AbilityFolder, R>(
    some: ReadonlyArray<A>,
    make: (one: A) => Effect.Effect<Loaded, AbilityNotLoaded, R>,
  ) =>
    Effect.forEach(
      some,
      (one) =>
        Effect.result(make(one)).pipe(
          Effect.map((result) => results.set(one.folder, result)),
        ),
      { discard: true },
    );

  const [readable, unreadable] = Array.separate(
    yield* Effect.forEach(folders, (one) => Effect.result(workflowOf(one))),
  );
  for (const failure of unreadable) {
    results.set(failure.folder, Result.fail(failure));
  }
  yield* load(
    readable.filter(({ workflow }) => Option.isNone(workflow)),
    loadCode,
  );

  // A workflow comes after the workflows that it calls.
  let waiting: ReadonlyArray<WorkflowFolder> = readable.flatMap(
    ({ workflow, ...one }) =>
      Option.toArray(workflow).map((file) => ({ ...one, workflow: file })),
  );
  const names = new Set(
    provided.abilities.map(({ contract }) => contract.name),
  );
  const besides = ({ folder }: AbilityFolder, name: string) =>
    paths.join(paths.dirname(folder), name);
  while (waiting.length > 0) {
    const later = new Set(waiting.map(({ folder }) => folder));
    const isReady = (one: WorkflowFolder) =>
      !abilitiesIn(one.workflow).some(
        (used) => !names.has(used) && later.has(besides(one, used)),
      );
    const ready = waiting.filter(isReady);
    if (ready.length === 0) {
      yield* load(waiting, ({ folder }) =>
        AbilityNotLoaded.make({
          folder,
          reason: "It calls a workflow that calls it, or itself",
        }),
      );
      break;
    }
    yield* load(ready, (one) =>
      loadWorkflow(
        one,
        (name) =>
          Option.fromUndefinedOr(results.get(besides(one, name))).pipe(
            Option.flatMap(Result.getSuccess),
            Option.getOrUndefined,
          ),
        provided,
      ),
    );
    waiting = waiting.filter((one) => !isReady(one));
  }
  return results;
});
