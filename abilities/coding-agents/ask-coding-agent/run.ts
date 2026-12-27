import { makeRunAgent } from "../_coding-agents/service.ts";
import { AskCodingAgent } from "./contract.ts";

export const AskCodingAgentImplementation = AskCodingAgent.implement(
  makeRunAgent("read"),
);
