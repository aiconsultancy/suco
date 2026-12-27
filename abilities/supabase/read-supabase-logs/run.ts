import { DateTime, Effect, Formatter, Schema } from "effect";
import { hide, hideValues } from "../_supabase/clean.ts";
import { makeSupabase, Project } from "../_supabase/index.ts";
import { MOST, ReadSupabaseLogs, SOURCES, Time } from "./contract.ts";

const at = (names: string) =>
  names.split(" ").map((name) => `log_attributes['${name}']`);
/** Each source has some of these, and Supabase gives an empty text for the others. */
const STATUS = at("response.status_code res.statusCode status");
const LEVEL = [...at("parsed.error_severity level"), "severity_text"];
const REST = at(
  "request.method req.method method request.path request.pathname req.url path execution_id parsed.sql_state_code parsed.detail parsed.hint",
);
const REASON = at("msg error error.message rawError");
/** With the ID, because many lines can have the same time. */
const PLACE = "concat(toString(timestamp), ' ', id)";
const COLUMNS = `timestamp as time, ${PLACE} as place, source, event_message, array(${[...STATUS, ...LEVEL, ...REST].join(", ")}) as start, array(${REASON.join(", ")}) as reason`;
const IS_ERROR = [
  ...STATUS.map((one) => `toInt32OrZero(${one}) >= 400`),
  ...LEVEL.map((one) => `lower(${one}) in ('error', 'fatal', 'panic')`),
].join(" or ");
/** With both doubled, a text cannot leave its place, also if `\` means nothing there. */
const quoted = (text: string) => `'${text.replace(/[\\']/gu, "$&$&")}'`;

const { Array, String, Struct } = Schema;
const First = Struct({ time: Time });
const Row = Struct({
  time: Time,
  place: String,
  source: String,
  event_message: String,
  start: Array(String),
  reason: Array(String),
});
/** An error has the HTTP status 200 too. With this, the reason has what it says. */
const NoError = Schema.Json.check(
  Schema.makeFilter((error) => error === null || Formatter.format(error)),
);

const lineOf = ({ time, source, start, reason, ...row }: typeof Row.Type) => {
  // The line of a call only repeats it, with an IP address and what is after the `?`.
  const isRepeated = source.endsWith("edge_logs") || reason.some(Boolean);
  const parts = [...start, ...(isRepeated ? reason : [row.event_message])];
  // In a path, there can be the token of a link for sign-in after the `?`.
  const all = [...new Set(parts)]
    .map((part) => part.replace(/^(\/[^?#\s]*)[?#]\S*$/u, "$1"))
    .filter(Boolean)
    .join(" ");
  const whole = hide(source === "postgres_logs" ? hideValues(all) : all);
  // With `u`, this does not cut a character in two.
  return { time, source, text: whole.replace(/^([^]{1000})[^]+$/u, "$1…") };
};

export const ReadSupabaseLogsImplementation = ReadSupabaseLogs.implement(
  Effect.map(makeSupabase, (connect) =>
    Effect.fn(function* (input, { secrets }) {
      const { project, service, errors, search, to, minutes = 60 } = input;
      const get = connect(yield* secrets.SUPABASE_ACCESS_TOKEN);
      const path = `/v1/projects/${project}`;
      const { status: projectStatus } = yield* get(path, Project);
      // Supabase rounds to the nearest minute, and takes at most a day. No line must be lost.
      const last = (to ?? (yield* DateTime.now)).pipe(
        DateTime.startOf("minute"),
        DateTime.add({ minutes: 1 }),
      );
      // The next part is of the same time, also if it is later now.
      const [start = "", end = "", place] = input.next?.split("|") ?? [
        last.pipe(
          DateTime.subtract({ minutes: Math.min(minutes + 1, 1440) }),
          DateTime.formatIso,
        ),
        DateTime.formatIso(last),
      ];
      const ask = <A>(row: Schema.Codec<A, unknown>, sql: string) =>
        get(
          `${path}/analytics/endpoints/logs`,
          Struct({ error: Schema.optionalKey(NoError), result: Array(row) }),
          { sql, iso_timestamp_start: start, iso_timestamp_end: end },
        );
      const pattern = search?.replace(/[\\%_]/gu, "\\$&");
      const where = [
        `source in (${SOURCES[service].map(quoted).join(", ")})`,
        // Up to the last microsecond of `to`. ClickHouse takes no `Z` here.
        to && `timestamp <= '${DateTime.formatIso(to).replace("Z", "999")}'`,
        place && `${PLACE} <= ${quoted(place)}`,
        errors && `(${IS_ERROR})`,
        pattern && `event_message ilike ${quoted(`%${pattern}%`)}`,
      ].filter(Boolean);
      const newest = `select ${COLUMNS} from logs where ${where.join(" and ")} order by timestamp desc, id desc limit ${MOST + 1}`;
      const oldest =
        "select timestamp as time from logs order by timestamp limit 1";
      const [{ result }, first] = yield* Effect.all(
        [ask(Row, newest), ask(First, oldest)],
        { concurrency: 2 },
      );
      return {
        projectStatus,
        lines: result.slice(0, MOST).map(lineOf),
        next: result[MOST] ? [start, end, result[MOST].place].join("|") : null,
        oldest: first.result[0]?.time ?? null,
      };
    }),
  ),
);
