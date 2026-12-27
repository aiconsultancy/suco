import { Effect } from "effect";
import { makeGrafana } from "../_grafana/index.ts";
import { ReadGrafanaDashboard } from "./contract.ts";

export const ReadGrafanaDashboardImplementation =
  ReadGrafanaDashboard.implement(
    Effect.map(makeGrafana, (connect) =>
      Effect.fn(function* ({ uid }, { secrets }) {
        const grafana = yield* connect(secrets.GRAFANA_TOKEN);
        const { meta, dashboard } = yield* grafana.dashboard(uid);
        return { ...meta, url: grafana.linkTo(meta.url), dashboard };
      }),
    ),
  );
