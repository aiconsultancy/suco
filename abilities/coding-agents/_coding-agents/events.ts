import { Predicate, Schema } from "effect";
import type { ChildProcessSpawner } from "effect/process";

const optional = Schema.optionalKey;
const Part = Schema.Struct({
  type: optional(Schema.String),
  text: optional(Schema.String),
  messageID: optional(Schema.String),
  reason: optional(Schema.String),
});
const Message = Schema.Union([
  Schema.String,
  Schema.Struct({
    message: optional(Schema.String),
    content: Part.pipe(Schema.Array, optional),
  }),
]);

/**
 * One line of the output of an agent, with only what Suco uses. Claude Code has a `session_id`, Codex
 * a `thread_id` and an `item`, and OpenCode a `sessionID` and a `part`.
 * https://code.claude.com/docs/en/agent-sdk/typescript#message-types
 * https://learn.chatgpt.com/docs/non-interactive-mode
 */
export const AgentEvent = Schema.Struct({
  type: Schema.String,
  session_id: optional(Schema.String),
  thread_id: optional(Schema.String),
  sessionID: optional(Schema.String),
  /** Only an agent that Claude Code started has a parent. */
  parent_tool_use_id: Schema.String.pipe(Schema.NullOr, optional),
  is_error: optional(Schema.Boolean),
  result: optional(Schema.String),
  errors: Schema.String.pipe(Schema.Array, optional),
  error: optional(Message),
  message: optional(Message),
  item: optional(Part),
  part: optional(Part),
});
export type AgentEvent = typeof AgentEvent.Type;

/** What Suco keeps of the output of an agent. All of it can be more than the memory can hold. */
export interface Said {
  readonly session?: string | undefined;
  readonly answer: string;
  /** The message that the answer is from. */
  readonly source?: string | undefined;
  /** The last two. An agent can go on after an error, so an earlier one is not the reason. */
  readonly errors: ReadonlyArray<string>;
  readonly endedWell: boolean;
}
export const NOTHING: Said = { answer: "", errors: [], endedWell: false };
/** What an event changes in it, for one agent. */
export type Read = (event: AgentEvent, said: Said) => Partial<Said>;

export const keepWith =
  (read: Read) =>
  (said: Said, event: AgentEvent): Said => {
    const { error, errors = [], message, session_id, thread_id } = event;
    const texts = [
      Predicate.isString(error) ? error : error?.message,
      Predicate.isString(message) ? message : message?.message,
      event.is_error ? event.result : undefined,
    ].filter(Predicate.isNotUndefined);
    return {
      ...said,
      session: session_id ?? thread_id ?? event.sessionID ?? said.session,
      errors: [...said.errors, ...texts, ...errors].slice(-2),
      ...read(event, said),
    };
  };

const REASONS = {
  "It is not signed in, or its key is wrong":
    /\b401\b|authentication|unauthorized|log ?in\b|logged in|sign ?in\b|api key/iu,
  "It does not have this model":
    /model_not_found|model\b.{0,80}\b(?:not (?:exist|found|supported)|unavailable)|(?:no such|unknown|invalid) model/iu,
  "The limit of the subscription or of the account is reached":
    /\b429\b|rate.?limit|(?:usage|session|weekly) limit|quota|billing|credit/iu,
  "This version does not know an option. Update it":
    /(?:unknown|unexpected|unrecognized) (?:option|argument|flag)/iu,
};

/**
 * Say in our own words why an agent did not come to a good end, if it did not. What it says itself
 * can have a key in it, or a text of a file.
 */
export const problemOf = (
  end: ChildProcessSpawner.ExitStatus | undefined,
  { errors, endedWell }: Said,
  stderr: ReadonlyArray<string>,
) => {
  if (end === undefined) {
    return "The time is up";
  }
  const code = end._tag === "Exited" ? `exit code ${end.code}` : end.signal;
  if (endedWell && code === "exit code 0") {
    return undefined;
  }
  const all = (errors.length > 0 ? errors : stderr).join("\n");
  const [reason = "To see why, start it in this folder yourself"] =
    Object.entries(REASONS).find(([, pattern]) => pattern.test(all)) ?? [];
  return `The agent ${endedWell ? "failed" : "did not say that its turn ended well"} (${code}). ${reason}`;
};
