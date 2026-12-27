import { Effect, Schema } from "effect";
import * as Home from "../_home-assistant/index.ts";
import { CheckHomeAssistant, Entry, Issue, Status, Text } from "./contract.ts";

/** An integration is in the last two for a moment, also if all is well. */
const FINE = ["loaded", "setup_in_progress", "unload_in_progress"];

const { Struct } = Schema;
const OwnEntry = Struct({ ...Entry.fields, disabled_by: Text });
const Entries = Schema.Array(OwnEntry);
const isBroken = ({ disabled_by, state }: typeof OwnEntry.Type) =>
  disabled_by === null && !FINE.includes(state);
const OwnIssue = Struct({ ...Issue.fields, ignored: Schema.Boolean });
const Issues = Struct({ issues: Schema.Array(OwnIssue) });

const cut = <A>(all: ReadonlyArray<A>) => ({
  first: all.slice(0, 100),
  found: all.length,
  more: all.length > 100,
});

export const CheckHomeAssistantImplementation = CheckHomeAssistant.implement(
  Effect.map(Home.makeConnect, (connect) =>
    Effect.fn(function* (_, { secrets }) {
      const ask = yield* connect(yield* secrets.HOME_ASSISTANT_TOKEN);
      const now = yield* ask("get_config", Status);
      const integrations = yield* ask("config_entries/get", Entries).pipe(
        Effect.map((all) => cut(all.filter(isBroken))),
        Home.orNull,
      );
      const repairs = yield* ask("repairs/list_issues", Issues).pipe(
        Effect.map(({ issues: all }) => cut(all.filter((one) => !one.ignored))),
        Home.orNull,
      );
      const states = (yield* Home.readStates(ask)).filter(
        (one) => !Home.isPlace(one.entity_id),
      );
      const lost = states.filter(({ state }) => state === "unavailable");
      const updates = states.filter(
        (one) => one.entity_id.startsWith("update.") && one.state === "on",
      );
      return {
        ...now,
        integrations,
        unavailable: cut(lost.map((one) => one.entity_id)),
        repairs,
        updates: cut(
          updates.map((one) => ({
            id: one.entity_id,
            name: Home.describe(one).name,
            installed: Home.textOf(one.attributes["installed_version"]),
            latest: Home.textOf(one.attributes["latest_version"]),
          })),
        ),
      };
    }, Effect.scoped),
  ),
);
