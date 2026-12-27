import { Array, Effect, Schedule, Schema } from "effect";
import * as Home from "../_home-assistant/index.ts";
import { ActionUncertain, RunHomeAction } from "./contract.ts";

const { NullOr, optionalKey, Struct, Unknown } = Schema;
const Target = Struct({ domain: optionalKey(Schema.Array(Schema.String)) });
const Targets = Struct({ entity: Target.pipe(Schema.Array, optionalKey) });
/** It has a `target` if it is for entities, and a `response` if it gives something. */
const Action = Struct({
  fields: Schema.Record(Schema.String, Unknown),
  target: optionalKey(NullOr(Targets)),
  response: optionalKey(Unknown),
});
const Domain = Schema.Record(Schema.String, Action);
const Actions = Schema.Record(Schema.String, Domain);
const Done = Struct({ response: optionalKey(Schema.Json) });

/** Before it did something. But with more entities, some can be done before one is not valid. */
const isRefused = (error: Home.HomeAssistantFailed, count: number) =>
  /^(?:invalid_format|not_found|unauthorized)$/u.test(error.code ?? "") ||
  error.reason === "Unauthorized" ||
  (error.code === "service_validation_error" && count < 2);

/** With one of these, an action is also for entities that are not in `entities`. */
const OTHER =
  /^(?:(?:entity|device|area|floor|label)_ids?|entity_globs|domains)$|(?:^|_)entities$/u;

const isTexts = Schema.is(Schema.Array(Schema.String));

/** Home Assistant says that all is well if it does nothing for an entity, so look before. */
const problemWith = (
  { target, fields }: typeof Action.Type,
  entities: ReadonlyArray<Home.State>,
  data: Schema.JsonObject,
) => {
  const isForEntities = Boolean(target) || "entity_id" in fields;
  if (Object.keys(data).some((name) => OTHER.test(name))) {
    return "takes no other way to choose entities in `data`, but only `entities`";
  }
  if (isForEntities !== entities.length > 0) {
    return isForEntities ? "needs `entities`" : "takes no `entities`";
  }
  const domains = (target?.entity ?? []).flatMap(({ domain = [] }) => domain);
  for (const one of entities) {
    const { entity_id: id } = one;
    const { entity_id: members } = one.attributes;
    // A scene has such a list too, but it does more than switch them.
    if (isTexts(members) && Home.domainOf(id) !== "scene") {
      return members.length === 0
        ? `is not for the group ${id}, and nothing is in it`
        : `is not for the group ${id}, but you can give what is in it: ${members.join(", ")}`;
    }
    if (domains.length > 0 && !domains.includes(Home.domainOf(id))) {
      return `does nothing for ${id}, but only for ${domains.join(", ")}`;
    }
  }
  return undefined;
};

export const RunHomeActionImplementation = RunHomeAction.implement(
  Effect.map(Home.makeConnect, (connect) =>
    Effect.fn(function* ({ action, entities = [], data = {} }, { secrets }) {
      const ask = yield* connect(yield* secrets.HOME_ASSISTANT_TOKEN);
      const [domain = "", service = ""] = action.split(/\.(.*)/u);
      const actions = yield* ask("get_services", Actions);
      const found = actions[domain]?.[service];
      if (found === undefined) {
        const known = Object.keys(actions[domain] ?? actions).join(", ");
        return yield* Home.failed(`There is ${known}, but no ${action}`);
      }
      const look = Home.readStates(ask).pipe(
        Effect.flatMap((all) => Effect.forEach(entities, Home.findIn(all))),
      );
      const old = yield* look;
      const problem = problemWith(found, old, data);
      if (problem) {
        return yield* Home.failed(`${action} ${problem}`);
      }
      const { response } = yield* ask("call_service", Done, {
        domain,
        service,
        service_data: data,
        ...(entities.length > 0 && { target: { entity_id: entities } }),
        ...(found.response !== undefined && { return_response: true }),
      }).pipe(
        Effect.mapError((error) =>
          isRefused(error, entities.length)
            ? error
            : ActionUncertain.make({ reason: error.reason }),
        ),
      );
      // A device can tell its new state some time after the action is done.
      const after = yield* look.pipe(
        Effect.map(
          Array.zipWith(old, (now, was) => ({
            ...Home.describe(was),
            before: Home.describe(was).state,
            after: Home.describe(now).state,
            changed: now.last_updated !== was.last_updated,
          })),
        ),
        Effect.repeat({
          until: (all) => all.every(({ changed }) => changed),
          schedule: Schedule.spaced("500 millis"),
          times: 6,
        }),
        Effect.mapError(({ reason }) =>
          ActionUncertain.make({ reason: `It is done, but ${reason}` }),
        ),
      );
      return {
        entities: after,
        ...(response !== undefined && { answer: response }),
      };
    }, Effect.scoped),
  ),
);
