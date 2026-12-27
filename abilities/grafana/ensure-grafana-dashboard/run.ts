import { Effect, Equal, Record, Schema } from "effect";
import { makeGrafana } from "../_grafana/index.ts";
import { DashboardConflict, EnsureGrafanaDashboard } from "./contract.ts";

const { Int, String, Struct } = Schema;
const Saved = Struct({ uid: String, url: String, version: Int });

/** Without what Grafana sets itself. An `id` of another Grafana can be that of another dashboard here. */
const contentOf = (dashboard: Schema.JsonObject) =>
  Record.filter(
    dashboard,
    (_, name) => !["id", "version", "iteration"].includes(name),
  );

export const EnsureGrafanaDashboardImplementation =
  EnsureGrafanaDashboard.implement(
    Effect.map(makeGrafana, (connect) =>
      Effect.fn(function* (input, { secrets }) {
        const { uid } = input.dashboard;
        const grafana = yield* connect(secrets.GRAFANA_TOKEN);
        const old = yield* grafana.dashboard(uid).pipe(
          Effect.catchIf(
            (error) => error.status === 404,
            () => Effect.succeed(null),
          ),
        );
        const content = contentOf(input.dashboard);
        // Without a folder, Grafana moves the dashboard out of the one where it is.
        const { folderUid = old?.meta.folderUid, message, version } = input;
        if (old !== null) {
          const { meta, dashboard } = old;
          if (
            folderUid === meta.folderUid &&
            Equal.equals(content, contentOf(dashboard))
          ) {
            const url = grafana.linkTo(meta.url);
            return { uid, url, version: meta.version, changed: false };
          }
          if (version !== meta.version) {
            return yield* DashboardConflict.make({
              provisioned: meta.provisioned,
              reason: meta.provisioned
                ? "It comes from a file, so make the change in that file"
                : "Read it with `read-grafana-dashboard`, make the change in that one, and give its `version`",
            });
          }
        } else if (version !== undefined) {
          return yield* DashboardConflict.make({
            provisioned: false,
            reason:
              "It is not there any more. To make it again, leave out `version`",
          });
        }
        const saved = yield* grafana.post(
          "/api/dashboards/db",
          { dashboard: { ...content, version }, folderUid, message },
          Saved,
        );
        return { ...saved, url: grafana.linkTo(saved.url), changed: true };
      }),
    ),
  );
