import { hidePrivate } from "suco/hide";

/** Also a long text of hex. It can be a key, and the ID of a trace is shorter. */
export const hide = (text: string) =>
  hidePrivate(text).replaceAll(/(?<![\w-])[\da-f]{40,}/giu, "<hidden>");
