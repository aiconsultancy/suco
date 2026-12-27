import { Effect, Record, Schema } from "effect";
import * as Home from "../_home-assistant/index.ts";
import { FindHomeEntities } from "./contract.ts";

/** The keys to see a camera or a picture, and where somebody is. */
const LEFT_OUT =
  /^(?:access_token|entity_picture.*|latitude|longitude|gps_accuracy|user_id)$/u;

const { NullOr, optionalKey, Struct } = Schema;
const optional = optionalKey(Schema.String);
const Area = Struct({ area_id: Schema.String, name: Schema.String });
const Areas = Schema.Array(Area);
const Device = Struct({ id: Schema.String, area_id: NullOr(Schema.String) });
const Devices = Schema.Array(Device);
/** `ei` is the entity, `ai` its own area, and `di` its device, which can have an area too. */
const Entity = Struct({ ei: Schema.String, ai: optional, di: optional });
const Entities = Struct({ entities: Schema.Array(Entity) });

/** The names of the areas, and the one of each entity. */
const readAreas = Effect.fnUntraced(function* (ask: Home.Ask) {
  const areas = yield* Home.orNull(ask("config/area_registry/list", Areas));
  const devices = yield* Home.orNull(
    ask("config/device_registry/list", Devices),
  );
  const list = "config/entity_registry/list_for_display";
  const listed = yield* Home.orNull(ask(list, Entities));
  // Without the list of the entities, no area of an entity is known.
  const named = listed && areas;
  const nameOf = new Map(named?.map(({ area_id, name }) => [area_id, name]));
  const ofDevice = new Map(devices?.map(({ id, area_id }) => [id, area_id]));
  const areaOf = new Map(
    listed?.entities.map(({ ei, ai, di = "" }) => [
      ei,
      nameOf.get(ai ?? ofDevice.get(di) ?? ""),
    ]),
  );
  const areasKnown = named !== null && devices !== null;
  return { names: [...nameOf.values()], areaOf, areasKnown };
});

const isSame = (wanted: string | undefined, value: string | null) =>
  wanted === undefined || wanted.toLowerCase() === value?.toLowerCase();

export const FindHomeEntitiesImplementation = FindHomeEntities.implement(
  Effect.map(Home.makeConnect, (connect) =>
    Effect.fn(function* (input, { secrets }) {
      const { domain, area, state, words = "", after = "" } = input;
      const ask = yield* connect(yield* secrets.HOME_ASSISTANT_TOKEN);
      const { names, areaOf, areasKnown } = yield* readAreas(ask);
      if (area !== undefined && !names.some((name) => isSame(area, name))) {
        const known = names.join(", ") || "not known";
        return yield* Home.failed(`The areas are ${known}`);
      }
      const parts = words.toLowerCase().split(/\s+/u);
      const found = (yield* Home.readStates(ask))
        .map((one) => ({
          ...Home.describe(one),
          class: Home.textOf(one.attributes["device_class"]),
          area: areaOf.get(one.entity_id) ?? null,
          since: one.last_changed,
          ...(input.attributes === true && {
            attributes: Record.filter(
              one.attributes,
              (_, name) => !LEFT_OUT.test(name),
            ),
          }),
        }))
        .filter((one) => {
          const all = [one.id, one.name, one.class, one.area].join(" ");
          return (
            isSame(domain, Home.domainOf(one.id)) &&
            (domain !== undefined || !Home.isPlace(one.id)) &&
            isSame(area, one.area) &&
            isSame(state, one.state) &&
            parts.every((part) => all.toLowerCase().includes(part))
          );
        });
      const rest = found
        .filter(({ id }) => id > after)
        .toSorted((a, b) => (a.id < b.id ? -1 : 1));
      const entities = rest.slice(0, 100);
      const next = rest.length > 100 ? (entities.at(-1)?.id ?? null) : null;
      return { entities, found: found.length, next, areasKnown };
    }, Effect.scoped),
  ),
);
