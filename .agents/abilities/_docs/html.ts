const ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

export const escape = (text: string) =>
  text.replaceAll(/[&<>"]/gu, (character) => ENTITIES[character] ?? character);

/** Text in which `words` between backticks are code. */
export const prose = (text: string) =>
  escape(text).replaceAll(/`([^`]+)`/gu, "<code>$1</code>");
