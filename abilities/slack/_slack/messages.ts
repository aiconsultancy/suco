import { DateTime, Schema } from "effect";
import { maybe } from "./index.ts";

const { Array, Int, String, Struct } = Schema;
/** In characters. */
const LONGEST = 4000;

export const Time = Schema.DateTimeUtcFromString;
/** The same as an input. `annotate` would describe the time that Suco makes of it, and not the text. */
export const Moment = Time.pipe(
  Schema.annotateEncoded({
    description:
      "Such as 2026-12-26T00:00:00+01:00. Without a zone, it is in UTC",
  }),
);
/** The `ts` of a message is its ID, and its time in seconds. */
export const timeOf = (ts: string) => DateTime.fromEpochSeconds(Number(ts));
/** Also the part of a second counts, because many messages can be in the same one. */
export const tsOf = (time: DateTime.Utc) =>
  (DateTime.toEpochMillis(time) / 1000).toFixed(3);

/** What each answer has of a message. */
export const Message = {
  at: Time,
  author: String.annotate({
    description: "A name, or the ID if Slack does not give the name",
  }),
  text: String.annotate({
    description:
      "Empty if an app wrote it only with blocks. The `url` shows them",
  }),
  truncated: Schema.Boolean.annotate({
    description: `True if a text here had more than ${LONGEST} characters, and was cut`,
  }),
  url: String,
};

/** Slack writes a person as `<@U123>`, a channel as `<#C123|team>`, and a link as `<https://a.io|text>`. */
const TAG = /<([@#!]?)([^<>|]*)(?:\|([^<>]*))?>/gu;
/** The people and channels in a text, of which it has only the ID. */
export const idsIn = (text: string) =>
  [...text.matchAll(TAG)].flatMap(([, kind, id = "", label]) =>
    kind === "@" || (kind === "#" && !label) ? [id] : [],
  );
/** The text as people see it. */
export const show = (text: string, names: ReadonlyMap<string, string>) => {
  const whole = text
    .replaceAll(TAG, (_, kind: string, value: string, label: string = "") => {
      if (kind === "@" || kind === "#") {
        return `${kind}${label || (names.get(value) ?? value)}`;
      }
      if (kind === "!") {
        // Such as `<!here>`, `<!subteam^S123|@team>` or a date.
        return label || `@${value}`;
      }
      return label === "" || label === value ? value : `[${label}](${value})`;
    })
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
  return {
    text: whole.slice(0, LONGEST).toWellFormed(),
    truncated: whole.length > LONGEST,
  };
};

const Attachment = Struct({
  title: maybe(String),
  text: maybe(String),
  fallback: maybe(String),
});
/** A message as `conversations.history` gives it. */
export const Raw = Struct({
  ts: String,
  text: maybe(String),
  /** An app has one of the next ones in place of it. */
  user: maybe(String),
  username: maybe(String),
  bot_profile: maybe(Struct({ name: maybe(String) })),
  bot_id: maybe(String),
  files: maybe(Array(Struct({ name: maybe(String), title: maybe(String) }))),
  attachments: maybe(Array(Attachment)),
  thread_ts: maybe(String),
  reply_count: maybe(Int),
});
export type Raw = typeof Raw.Type;
const textsOf = ({ text, attachments }: Raw) => [
  text ?? "",
  ...(attachments ?? []).map((one) =>
    [one.title, one.text || one.fallback].filter(Boolean).join(": "),
  ),
];
export const idsOf = (raw: Raw) => [
  ...(raw.user ? [raw.user] : []),
  ...textsOf(raw).flatMap(idsIn),
];

/** The form of a link to a message, as Slack itself makes it. */
export const linkOf = (
  workspace: string,
  channel: string,
  { ts, thread_ts }: Raw,
) =>
  `${workspace}archives/${channel}/p${ts.replace(".", "")}${thread_ts && thread_ts !== ts ? `?thread_ts=${thread_ts}&cid=${channel}` : ""}`;
const LINK = /\/archives\/([CDG][A-Z\d]+)\/p(\d+)(\d{6})(?:$|[?#])/u;
export const ThreadLink = String.check(Schema.isPattern(LINK)).annotate({
  description:
    "The link of one of its messages, as `Copy link` in Slack gives it",
});
/** Only what is in the link, and not its server: the token goes nowhere else. */
export const placeOf = (link: string) => {
  const [, channel = "", seconds = "", rest = ""] = LINK.exec(link) ?? [];
  const thread = URL.parse(link)?.searchParams.get("thread_ts");
  return { channel, ts: thread ?? `${seconds}.${rest}` };
};

export const Whole = {
  ...Message,
  attachments: Array(String).annotate({
    description: "What an app added, or what is behind a link",
  }),
  files: Array(String).annotate({ description: "Only their names" }),
};
export const wholeOf = (
  raw: Raw,
  url: string,
  names: ReadonlyMap<string, string>,
) => {
  const texts = textsOf(raw).map((one) => show(one, names));
  const [text = "", ...attachments] = texts.map((one) => one.text);
  const app = raw.username || raw.bot_profile?.name || raw.bot_id;
  return {
    at: timeOf(raw.ts),
    author: names.get(raw.user ?? "") ?? app ?? "unknown",
    text,
    truncated: texts.some((one) => one.truncated),
    url,
    attachments,
    files: (raw.files ?? []).map(
      ({ name, title }) => name || title || "without a name",
    ),
  };
};
