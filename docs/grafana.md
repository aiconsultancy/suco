# Grafana

Suco does not have these abilities built in. Add them first:

```sh
suco add grafana
```

Five abilities work with a [Grafana](https://grafana.com) server:

| Ability                    | What it does                                                        |
| -------------------------- | ------------------------------------------------------------------- |
| `find-grafana-dashboards`  | Finds dashboards by the words of their title or by a tag            |
| `read-grafana-dashboard`   | Reads a dashboard by its `uid`, with its JSON, `version` and folder |
| `read-grafana-alerts`      | Says which alerts fire now, and which of them are silenced          |
| `ensure-grafana-dashboard` | Makes sure that a dashboard is there, or changes it                 |
| `silence-grafana-alert`    | Sends no messages for alerts with exact labels for some time        |

## What they need

- **The address of your Grafana.** Set `GRAFANA_URL`, such as `https://grafana.example.com`. It can have a path. Only you
  can set it, and not an agent, because the token goes there.
- **The [secret](secrets.md) `GRAFANA_TOKEN`.** Make it in Grafana under **Administration > Users and access > Service
  accounts**. To read, the role `Viewer` is enough. To save a dashboard or to silence an alert, it must be `Editor`.

## Find dashboards

```sh
suco run find-grafana-dashboards --input '{"query":"latency"}'
```

It gives at most 25, and `more` is true if there are more. **It finds only what the token can see.** If the token has no
rights, Grafana gives an empty list and no error.

## See what fires

```sh
suco run read-grafana-alerts
```

- It gives at most 50 alerts. Those with the `state` `active` come first.
- An alert that is `suppressed` fires too, but nobody gets a message, because somebody silenced it or another alert
  hides it.
- **It has only the alerts of the Alertmanager in Grafana.** If your alerts are in Prometheus or in another
  Alertmanager, they are not here.

## Save a dashboard

Make a new dashboard:

```sh
suco run ensure-grafana-dashboard --input - <<'JSON'
{
  "dashboard": { "uid": "api-health", "title": "API Health", "schemaVersion": 39, "panels": [] },
  "message": "First version"
}
JSON
```

To change a dashboard that is already there, read it first, change the JSON that you got, and save it with its
`version`:

```sh
suco run read-grafana-dashboard --input '{"uid":"api-health"}'
suco run ensure-grafana-dashboard --input - <<'JSON'
{
  "dashboard": { "uid": "api-health", "title": "API Health", "schemaVersion": 39, "panels": [], "tags": ["api"] },
  "version": 1,
  "message": "Add tag"
}
JSON
```

- If the same dashboard is there, it changes nothing, and `changed` is false. A key that you left out counts as a
  change. The keys `id`, `version` and `iteration` mean nothing, because Grafana sets them.
- **It never replaces a dashboard that you did not read.** If there is another one with this `uid`, the error
  `DashboardConflict` changes nothing and tells you to read it with `read-grafana-dashboard`, make the change in that
  one, and give its `version`.
- If somebody changed it in between, Grafana refuses it. If somebody deleted it, it does not come back. The old versions
  stay in Grafana.
- It stays in its folder, but `folderUid` moves it to another one.
- **If `provisioned` is true, the dashboard comes from a file, and only the file can change it.** It is false for one
  from a file with `allowUiUpdates`, because Grafana lets you change that one.

## Silence an alert

```sh
suco run silence-grafana-alert --input \
  '{"labels":{"alertname":"HighLatency","env":"prod"},"durationMinutes":30,"comment":"Planned deploy"}'
```

- **Nobody gets a message for these alerts then**, so the effect of this ability is `destroys`, and your agent can ask
  you first.
- The labels are exact, and `alertname` must be one of them. With more labels, it silences fewer alerts.
- `silencesAlerts` says how many alerts that fire now have these labels. If it is 0, look if the labels are right.
- It takes 7 days at most. If there is a silence with the same labels that lasts long enough, also from a person, it
  changes nothing. If not, it makes one more, and leaves the others as they are.

## Errors

After `RequestFailed` and `DashboardConflict`, nothing has changed. After `RequestUncertain`, nobody knows that, so look
in Grafana before you try again.
