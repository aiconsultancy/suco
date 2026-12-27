import { Effect, Schema } from "effect";
import { makeGrafana } from "../_grafana/index.ts";
import { Dashboard, FindGrafanaDashboards, MOST } from "./contract.ts";

export const FindGrafanaDashboardsImplementation =
  FindGrafanaDashboards.implement(
    Effect.map(makeGrafana, (connect) =>
      Effect.fn(function* (words, { secrets }) {
        const grafana = yield* connect(secrets.GRAFANA_TOKEN);
        const all = yield* grafana.get("/api/search", Schema.Array(Dashboard), {
          ...words,
          type: "dash-db",
          limit: String(MOST + 1),
        });
        return {
          dashboards: all
            .slice(0, MOST)
            .map((one) => ({ ...one, url: grafana.linkTo(one.url) })),
          more: all.length > MOST,
        };
      }),
    ),
  );
