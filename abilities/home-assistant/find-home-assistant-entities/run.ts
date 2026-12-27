import { Effect, Record, Schema } from "effect";
import * as Home from "../_home-assistant/index.ts";
import { FindHomeAssistantEntities } from "./contract.ts";

/** The keys to see a camera or a picture, and where somebody is. */
const LEFT_OUT =
  /^(?:access_token|entity_picture.*|latitude|longitude|gps_accuracy|user_id|location)$/iu;
const isShown = (_: unknown, name: string) => !LEFT_OUT.test(name);

const { Array, optionalKey, String, Struct } = Schema;
const optional = optionalKey(String);
const Areas = Array(Struct({ area_id: String, name: String }));
const Devices = Array(Struct({ id: String, area_id: Home.Text }));
/** `ei` is the entity, `ai` its own area, and `di` its device, which can have an area too. */
const Entity = Struct({ ei: String, ai: optional, di: optional });
const Entities = Struct({ entities: Array(Entity) });

/** The names of the areas, and the one of each entity. */
const readAreas = Effect.fnUntraced(function* (ask: Home.Ask) {
  const areas = yield* ask("config/area_registry/list", Areas);
  const devices = yield* ask("config/device_registry/list", Devices);
  const list = "config/entity_registry/list_for_display";
  const { entities } = yield* ask(list, Entities);
  const nameOf = new Map(areas.map(({ area_id, name }) => [area_id, name]));
  const ofDevice = new Map(devices.map(({ id, area_id }) => [id, area_id]));
  const idOf = new Map(
    entities.map(({ ei, ai, di = "" }) => [ei, ai ?? ofDevice.get(di) ?? ""]),
  );
  const areaOf = (id: string) => nameOf.get(idOf.get(id) ?? "") ?? null;
  return { names: [...nameOf.values()], areaOf };
}, Home.orNull);

const isSame = (wanted: string | undefined, value: string | null) =>
  wanted === undefined || wanted.toLowerCase() === value?.toLowerCase();

export const FindHomeAssistantEntitiesImplementation =
  FindHomeAssistantEntities.implement(
    Effect.map(Home.makeConnect, (connect) =>
      Effect.fn(function* (input, { secrets }) {
        const { domain, area, state, words = "", from = "" } = input;
        const ask = yield* connect(yield* secrets.HOME_ASSISTANT_TOKEN);
        const areas = yield* readAreas(ask);
        if (area && !areas?.names.some((name) => isSame(area, name))) {
          const known = areas?.names.join(", ") ?? "not known";
          return yield* Home.failed(`The areas are ${known}`);
        }
        const parts = words.toLowerCase().split(/\s+/u);
        const found = (yield* Home.readStates(ask))
          .map((one) => ({
            ...Home.describe(one),
            class: Home.textOf(one.attributes["device_class"]),
            area: areas?.areaOf(one.entity_id) ?? null,
            since: one.last_changed,
            ...(input.attributes === true && {
              attributes: Record.filter(one.attributes, isShown),
            }),
          }))
          .filter((one) => {
            const all = [one.id, one.name, one.class, one.area].join(" ");
            return (
              isSame(domain, Home.domainOf(one.id)) &&
              (Home.isPlace(domain ?? "") || !Home.isPlace(one.id)) &&
              isSame(area, one.area) &&
              isSame(state, one.state) &&
              parts.every((part) => all.toLowerCase().includes(part))
            );
          })
          .toSorted((a, b) => (a.id < b.id ? -1 : 1));
        const rest = found.filter(({ id }) => id >= from);
        return {
          entities: rest.slice(0, 100),
          found: found.length,
          next: rest[100]?.id ?? null,
          areasKnown: areas !== null,
        };
      }, Effect.scoped),
    ),
  );
