import { Schema } from "effect";
import { SecretMissing } from "suco";

/** The agent has not started, so nothing has changed. */
export class AgentNotStarted extends Schema.TaggedError<AgentNotStarted>()(
  "AgentNotStarted",
  { agent: Schema.String, reason: Schema.String },
) {}

/** What the contracts of all abilities that start an agent have. */
export const AGENT = {
  input: {
    agent: Schema.Literals(["claude", "codex", "opencode"]),
    folder: Schema.NonEmptyString.annotate({
      description: "Where the agent works, such as a clone of a repository",
    }),
    task: Schema.NonEmptyString.annotate({
      description:
        "All that the agent must know. It does not see your conversation, and cannot ask you anything",
    }),
    model: Schema.String.check(Schema.isPattern(/^[^-\s]\S*$/u))
      .annotate({
        description: "Such as `opus`, or `provider/model` for OpenCode",
      })
      .pipe(Schema.optionalKey),
    timeoutSeconds: Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 86_400 }),
    )
      .annotate({ description: "Then Suco stops the agent. Default: 1800" })
      .pipe(Schema.optionalKey),
  },
  output: {
    ok: Schema.Boolean.annotate({
      description: "If the turn ended well. The work can still be wrong",
    }),
    answer: Schema.String.annotate({
      description: "The last thing that the agent said",
    }),
    problem: Schema.optionalKey(Schema.String),
    seconds: Schema.Int,
    session: Schema.String.annotate({
      description: "To go on in the agent itself",
    }).pipe(Schema.optionalKey),
  },
  errors: [AgentNotStarted, SecretMissing],
  /** An agent gets only its own. Suco hides all of them in what the ability gives. */
  secrets: {
    ANTHROPIC_API_KEY: "a key for Claude Code, if you did not sign in to it",
    ANTHROPIC_AUTH_TOKEN: "a token for Claude Code, if you use a gateway",
    CLAUDE_CODE_OAUTH_TOKEN: "a token for Claude Code, from claude setup-token",
    CODEX_API_KEY: "a key for Codex, if you did not sign in to it",
    CODEX_ACCESS_TOKEN: "a token for Codex, if you did not sign in to it",
    OPENCODE_API_KEY: "a key for OpenCode Zen, if you did not sign in to it",
  },
} as const;
export type AgentTask = Schema.Struct.Type<typeof AGENT.input>;
export type AgentSecrets = typeof AGENT.secrets;
