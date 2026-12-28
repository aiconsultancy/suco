# Prometheus

Suco does not have these abilities built in. Add them first:

```sh
suco add prometheus
```

Two abilities read from a [Prometheus](https://prometheus.io) server. They change nothing.

| Ability                  | What it does                                                                |
| ------------------------ | --------------------------------------------------------------------------- |
| `query-prometheus`       | Runs a PromQL query, for one moment or for a time                           |
| `read-prometheus-status` | Says which targets are down, which alerts fire, and which rules do not work |

## What they need

Set `PROMETHEUS_URL` to the address of your Prometheus, such as `http://prometheus:9090`. Only you can set it, and not
an agent, because the token goes there.

If your Prometheus needs a bearer token, set the [secret](secrets.md) `PROMETHEUS_TOKEN`.

## Ask for values

```sh
suco run query-prometheus --input '{"query":"up == 0"}'
suco run query-prometheus --input \
  '{"query":"rate(http_requests_total[5m])","from":"2026-12-26T20:00:00+01:00","to":"2026-12-26T21:00:00+01:00"}'
```

Without `from`, you get one value of each series. With `from`, you get those of the time until `to`, or until now.

- **`lowest` and `highest` are of all points**, with their times. `samples` has at most 30 points of each series, and
  `thinned` is true if there were more.
- **Prometheus looks only at the points, and not between them.** The answer says in `step` how far they are apart. Without
  a `step` of your own, it is a thousandth of the time: 4 seconds for an hour, but 10 minutes for a week. For a long
  time, ask for the highest between them too, such as `max_over_time(node_load1[10m])`.
- `found` is 0 if there was no value at that time. This is also so if there is no such metric, so look for its name first:
  `count by (__name__) ({__name__=~".*disk.*"})`.
- If `warnings` is not empty, a part of the answer can be missing.
- A native histogram is no number, so the ability fails. Ask for a number of it, such as `histogram_avg(…)`.
- It gives at most 50 series. `more` is true if there are more.

## See if all is well

```sh
suco run read-prometheus-status
```

- `targetsNotUp` also has the targets that Prometheus did not look at yet. Their `health` is `unknown`.
- `alerts` has those that fire, and then those that are `pending`.
  Each has the rule `name` and a `summary`. Suco uses the `summary` annotation, then `description`, then
  the labels. It skips blank annotations and hides secrets it recognizes in rule names, summaries and
  label values. Check them before sharing.
- **Look at `brokenRules` too.** If Prometheus cannot calculate a rule with the `type` `alerting`, its alert never fires.
  One with the type `recording` makes values that an alert can need. If `alertRules` is 0, there are no alerts at all.
- Each list has at most the first 50. `found` says how many there are.
- Suco hides the passwords, tokens and keys that it finds in `lastError`, such as those in the address of a target.
  [It cannot find all](write.md#hide-what-is-private-in-a-text).

If Prometheus does not give the targets or the rules, the ability fails, and does not say that all is well.
