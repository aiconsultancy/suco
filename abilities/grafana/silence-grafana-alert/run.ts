import { DateTime, Effect, Equal, Schema } from "effect";
import { ALERTMANAGER, makeGrafana } from "../_grafana/index.ts";
import { SilenceGrafanaAlert } from "./contract.ts";

const { Boolean, String, Struct } = Schema;
const Matcher = Struct({
  name: String,
  value: String,
  isRegex: Boolean,
  isEqual: Boolean,
});
const Silence = Struct({
  id: String,
  startsAt: String,
  endsAt: Schema.DateTimeUtcFromString,
  comment: String,
  status: Struct({ state: String }),
  matchers: Schema.Array(Matcher),
});
const Saved = Struct({ silenceID: String });
const PATH = `${ALERTMANAGER}/silences`;

export const SilenceGrafanaAlertImplementation = SilenceGrafanaAlert.implement(
  Effect.map(makeGrafana, (connect) =>
    Effect.fn(function* (input, { secrets }) {
      const { labels, durationMinutes, comment, createdBy = "suco" } = input;
      const grafana = yield* connect(secrets.GRAFANA_TOKEN);
      const matchers = Object.entries(labels).map(([name, value]) => ({
        name,
        value,
        isRegex: false,
        isEqual: true,
      }));
      const silencesAlerts = (yield* grafana.alerts).filter((alert) =>
        // For Grafana, an empty label is the same as none.
        matchers.every(
          ({ name, value }) => value === (alert.labels[name] ?? ""),
        ),
      ).length;
      const old = (yield* grafana.get(PATH, Schema.Array(Silence))).find(
        (one) =>
          one.status.state === "active" &&
          one.comment === comment &&
          one.matchers.length === matchers.length &&
          matchers.every((wanted) =>
            one.matchers.some((matcher) => Equal.equals(matcher, wanted)),
          ),
      );
      const now = yield* DateTime.now;
      const end = DateTime.add(now, { minutes: durationMinutes });
      const { id, startsAt = DateTime.formatIso(now) } = old ?? {};
      // The same call can come again some moments later.
      if (
        old &&
        DateTime.isLessThan(end, DateTime.add(old.endsAt, { minutes: 1 }))
      ) {
        const endsAt = DateTime.formatIso(old.endsAt);
        return { id: old.id, startsAt, endsAt, silencesAlerts, changed: false };
      }
      const endsAt = DateTime.formatIso(end);
      const saved = yield* grafana.post(
        PATH,
        { id, matchers, startsAt, endsAt, createdBy, comment },
        Saved,
      );
      return {
        id: saved.silenceID,
        startsAt,
        endsAt,
        silencesAlerts,
        changed: true,
      };
    }),
  ),
);
