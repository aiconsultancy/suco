import { Effect, Record, Schema } from "effect";
import { hideSecrets } from "suco/hide";
import { Labels, makeAsk } from "../_prometheus/index.ts";
import { Alert, ReadPrometheusStatus } from "./contract.ts";

const { Array, optionalKey, String, Struct } = Schema;
const Health = { health: String, lastError: optionalKey(String) };
const Target = Struct({ ...Health, labels: Labels, scrapeUrl: String });
const Targets = Struct({ activeTargets: Array(Target) });
const Rule = Struct({
  ...Health,
  name: String,
  type: String,
  alerts: optionalKey(Array(Alert)),
});
const Rules = Struct({ groups: Array(Struct({ rules: Array(Rule) })) });

const cut = <A>(all: ReadonlyArray<A>) => ({
  first: all.slice(0, 50),
  found: all.length,
  more: all.length > 50,
});

export const ReadPrometheusStatusImplementation =
  ReadPrometheusStatus.implement(
    Effect.map(makeAsk, (ask) =>
      Effect.fn(function* (_, { secrets: { PROMETHEUS_TOKEN: token } }) {
        const targets = yield* ask(token, "targets", Targets, {
          state: "active",
        });
        // The list of the alerts does not say if a rule is broken.
        const answer = yield* ask(token, "rules", Rules);
        const all = targets.data.activeTargets;
        const rules = answer.data.groups.flatMap((group) => group.rules);
        const notUp = all.filter(({ health }) => health !== "up");
        return {
          targetsUp: all.length - notUp.length,
          targetsNotUp: cut(
            notUp.map(({ labels, scrapeUrl, health, lastError = "" }) => ({
              job: labels["job"] ?? "",
              instance: hideSecrets(labels["instance"] ?? scrapeUrl),
              health,
              lastError: hideSecrets(lastError),
            })),
          ),
          alerts: cut(
            rules
              .flatMap(({ alerts = [] }) => alerts)
              .map((one) => ({
                ...one,
                labels: Record.map(one.labels, (label) => hideSecrets(label)),
              }))
              // Those that fire come before those that are pending.
              .toSorted((a, b) => a.state.localeCompare(b.state)),
          ),
          alertRules: rules.filter(({ type }) => type === "alerting").length,
          brokenRules: cut(
            rules
              .filter(({ health }) => health !== "ok")
              .map(({ lastError = "", ...rule }) => ({
                ...rule,
                lastError: hideSecrets(lastError),
              })),
          ),
          warnings: [...targets.warnings, ...answer.warnings],
        };
      }),
    ),
  );
