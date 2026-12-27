import { DateTime, Effect, Schema } from "effect";
import * as Home from "../_home-assistant/index.ts";
import { ReadHomeAssistantHistory } from "./contract.ts";

/** `lu` is when it got the state `s`, in seconds. */
const Change = Schema.Struct({ s: Schema.String, lu: Schema.Finite });
const History = Schema.Record(Schema.String, Schema.Array(Change));

export const ReadHomeAssistantHistoryImplementation =
  ReadHomeAssistantHistory.implement(
    Effect.map(Home.makeConnect, (connect) =>
      Effect.fn(function* ({ entity, from, to }, { secrets }) {
        const end = to ?? (yield* DateTime.now);
        if (!DateTime.isLessThan(from, end)) {
          return yield* Home.failed("`from` is not before the end");
        }
        const ask = yield* connect(yield* secrets.HOME_ASSISTANT_TOKEN);
        const states = yield* Home.readStates(ask);
        const found = yield* Home.findIn(states)(entity);
        const { [entity]: all = [] } = yield* ask(
          "history/history_during_period",
          History,
          {
            entity_ids: [entity],
            start_time: DateTime.formatIso(from),
            end_time: DateTime.formatIso(end),
            significant_changes_only: false,
            minimal_response: true,
            no_attributes: true,
          },
        );
        // There is one for each new attribute too.
        const changes = all
          .filter(({ s }, index) => s !== all[index - 1]?.s)
          .map(({ s, lu }) => ({
            at: DateTime.formatIso(DateTime.makeUnsafe(lu * 1000)),
            state: Home.describe({ ...found, state: s }).state,
          }));
        const numbers = changes
          .map(({ state }) => Number(state.trim() || Number.NaN))
          .filter(Number.isFinite);
        return {
          ...Home.describe(found),
          changes: changes.slice(-200),
          found: changes.length,
          more: changes.length > 200,
          ...(numbers.length > 0 && {
            lowest: numbers.reduce((a, b) => Math.min(a, b)),
            highest: numbers.reduce((a, b) => Math.max(a, b)),
          }),
        };
      }, Effect.scoped),
    ),
  );
