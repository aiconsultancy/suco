/** Each `\` with what belongs to it: a whole emoji, a half of one (`half`), or any other sign. */
const ESCAPES =
  /\\(?:ud[89ab][\da-f]{2}\\ud[c-f][\da-f]{2}|(?<half>ud[89a-f][\da-f]{2})|[^])/gu;

/**
 * A text that was cut can end with half of an emoji. `JSON.stringify` writes such a half as `\ud83d`, and
 * strict programs refuse all of a JSON that has one, so here it is the sign `�`.
 */
export const withoutHalves = (json: string) =>
  // Nearly no JSON has one, and this look at a long one is fast.
  json.includes(String.raw`\ud`)
    ? json.replace(ESCAPES, (all, half?: string) => (half ? "\uFFFD" : all))
    : json;
