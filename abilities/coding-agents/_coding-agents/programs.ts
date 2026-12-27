import type { Read, Said } from "./events.ts";
import type { AgentSecrets, AgentTask } from "./index.ts";

/** With `change`, the agent can change files and run commands. */
export type Rights = "read" | "change";

/** How to start an agent without a conversation. Each one reads the task from its stdin. */
interface Program {
  readonly args: Readonly<Record<Rights, string>>;
  readonly variables: ReadonlyArray<string>;
  readonly keys: ReadonlyArray<keyof AgentSecrets>;
  readonly readOnlyEnv?: Readonly<Record<string, string>>;
  readonly read: Read;
}

/** Add a text to the answer, or begin a new answer if it is from another message. */
const add = (said: Said, source: string | undefined, text: string) => ({
  source,
  answer: source === said.source ? `${said.answer}\n\n${text}` : text,
});

const CLAUDE = "--print --output-format=stream-json --verbose --no-chrome";
const CODEX = "exec --json --skip-git-repo-check --web-search=disabled";
// Without `--standalone`, the work can be in a service that other sessions use too. It goes on
// when this program stops, and has other variables.
const OPENCODE = "run --standalone --format=json";

export const PROGRAMS: Readonly<Record<AgentTask["agent"], Program>> = {
  claude: {
    args: {
      read: `${CLAUDE} --restricted --strict-mcp-config --disable-slash-commands --tools=Read,Glob,Grep --disallowedTools=mcp__* --permission-mode=dontAsk`,
      change: `${CLAUDE} --permission-mode=auto --permission-prompts=none`,
    },
    variables: ["CLAUDE_CONFIG_DIR", "ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL"],
    keys: [
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "CLAUDE_CODE_OAUTH_TOKEN",
    ],
    read: ({ type, is_error, result, error, message, ...event }, said) => {
      if (type === "result") {
        // Work in the background gives one more result, and the first one can have the answer.
        const endedWell = is_error === false;
        const answer = endedWell && result && add(said, type, result);
        return { endedWell, ...answer };
      }
      const isOwn = type === "assistant" && !error && !event.parent_tool_use_id;
      const text =
        typeof message === "object" &&
        message.content?.findLast((one) => one.text)?.text;
      return isOwn && text && said.source !== "result" ? { answer: text } : {};
    },
  },
  codex: {
    args: {
      read: `${CODEX} --sandbox=read-only --ignore-user-config --ignore-rules --disable=hooks --disable=apps --disable=plugins`,
      change: `${CODEX} --sandbox=workspace-write`,
    },
    variables: ["CODEX_HOME", "CODEX_CA_CERTIFICATE"],
    keys: ["CODEX_API_KEY", "CODEX_ACCESS_TOKEN"],
    read: ({ type, item }, { answer, endedWell }) => ({
      answer: (item?.type === "agent_message" && item.text) || answer,
      endedWell: endedWell || type === "turn.completed",
    }),
  },
  opencode: {
    args: { read: `${OPENCODE} --agent=suco-reader`, change: OPENCODE },
    variables: ["OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR"],
    keys: ["OPENCODE_API_KEY"],
    readOnlyEnv: {
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      // The last rule that matches wins.
      OPENCODE_CONFIG_CONTENT: `{
        "agents": { "suco-reader": { "mode": "primary", "permissions": [
          { "action": "*", "resource": "*", "effect": "deny" },
          { "action": "read", "resource": "*", "effect": "allow" },
          { "action": "read", "resource": "*.env", "effect": "deny" },
          { "action": "read", "resource": "*.env.*", "effect": "deny" },
          { "action": "glob", "resource": "*", "effect": "allow" },
          { "action": "grep", "resource": "*", "effect": "allow" }
        ] } },
        "policies": [
          { "action": "mcp.use", "resource": "*", "effect": "deny" },
          { "action": "plugin.use", "resource": "*", "effect": "deny" }
        ]
      }`,
    },
    // After a step that ended with another reason, such as `tool-calls`, more must come.
    read: ({ type, part = {} }, said) => ({
      ...(type.startsWith("step_") && { endedWell: part.reason === "stop" }),
      ...(type === "text" && part.text && add(said, part.messageID, part.text)),
    }),
  },
};
