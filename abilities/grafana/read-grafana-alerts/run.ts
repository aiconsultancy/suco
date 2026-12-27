import { Effect } from "effect";
import { makeGrafana } from "../_grafana/index.ts";
import { MOST, ReadGrafanaAlerts } from "./contract.ts";

export const ReadGrafanaAlertsImplementation = ReadGrafanaAlerts.implement(
  Effect.map(makeGrafana, (connect) =>
    Effect.fn(function* (_, { secrets }) {
      const { alerts } = yield* connect(secrets.GRAFANA_TOKEN);
      const all = (yield* alerts)
        .map(({ status, ...one }) => ({ ...one, state: status.state }))
        // `active` comes before `suppressed`.
        .toSorted((a, b) => a.state.localeCompare(b.state));
      return {
        alerts: all.slice(0, MOST),
        found: all.length,
        more: all.length > MOST,
      };
    }),
  ),
);
