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
        matchers.every(({ name, value }) => value === alert.labels[name]),
      ).length;
      const now = yield* DateTime.now;
      const end = DateTime.add(now, { minutes: durationMinutes });
      const all = yield* grafana.get(PATH, Schema.Array(Silence));
      const old = all.find(
        (one) =>
          one.status.state === "active" &&
          // The same call can come again some moments later.
          DateTime.isLessThan(end, DateTime.add(one.endsAt, { minutes: 1 })) &&
          one.matchers.length === matchers.length &&
          matchers.every((wanted) =>
            one.matchers.some((matcher) => Equal.equals(matcher, wanted)),
          ),
      );
      if (old) {
        const { id, startsAt } = old;
        const endsAt = DateTime.formatIso(old.endsAt);
        return { id, startsAt, endsAt, silencesAlerts, changed: false };
      }
      const startsAt = DateTime.formatIso(now);
      const endsAt = DateTime.formatIso(end);
      const { silenceID: id } = yield* grafana.post(
        PATH,
        { matchers, startsAt, endsAt, createdBy, comment },
        Saved,
      );
      return { id, startsAt, endsAt, silencesAlerts, changed: true };
    }),
  ),
);
