import { Ability } from "suco";
import { AGENT } from "../_coding-agents/index.ts";

export class AskCodingAgent extends Ability("ask-coding-agent", {
  description:
    "Ask a coding agent a question about the files in a folder. Its tools for writing are off, but this is no sandbox. It is Claude Code, Codex or OpenCode, and each call uses your subscription or costs money.",
  effect: "destroys",
  ...AGENT,
}) {}
