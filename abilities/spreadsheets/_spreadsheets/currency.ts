/** A code such as EUR, what Excel and LibreOffice write in some countries, or a symbol as in € and US$. A cent is none. */
const SIGN = new RegExp(
  String.raw`^(?:[A-Z]{0,3}(?!¢)\p{Sc}|${Intl.supportedValuesOf("currency").join("|")}|kr|zł|Kč|Ft|[Ll]ei|лв|грн|TL|RM?|Rp|Rs|KSh|Php|CFA|SFr|S/|%)$`,
  "u",
);
/** A currency in front or behind, with a minus or brackets in any place. In a long text, a search could take minutes. */
const AMOUNT =
  /^(?=.{2,40}$)(?=.*[^\d\s.,()'’-])[\u200E\u200F]?[-(]?\s*(?<front>[^\d\s,()'’-]{0,4})\s*[-(]?\s*(?<digits>\d[\d.,\s'’]*?|-)(?:[.,]--)?\s*-?\s*(?<behind>[^\d\s,()'’-]{0,4})\s*\)?$/u;

/** Take the currency out of a text: `-$5.00`, `$(5.00)` and "$5.00-" are -5.00 in $. Without one, the text stays. */
export const amountOf = (text: string) => {
  const none = { sign: "", number: text };
  const found = AMOUNT.exec(text)?.groups;
  if (!found) {
    return none;
  }
  const { front, digits = "", behind } = found;
  const sign = `${front}${behind}`.replace(/(?<=\p{L})\.$/u, "");
  const others = text.replace(digits, "").replace(/[.,]--/u, "");
  const minus = others.replaceAll(/[^-()]/gu, "");
  // `PEN 12` can be a product, and `R12.1` a version. Real programs write `PEN 12.00`.
  const isCode = /^[A-Z/]+\d+(?:[.,]\d)?$/u.test(`${front}${digits}`);
  if (!SIGN.test(sign) || !["", "-", "()"].includes(minus) || isCode) {
    return none;
  }
  // In India, it is 12,34,567. Without a currency, this can also be a list.
  const isIndian = /^\d{1,2}(?:,\d{2})+,\d{3}(?!\d)/u.test(digits);
  // `$-` is 0.
  const number = digits
    .replace("-", "0")
    .replaceAll(isIndian ? "," : /(?<=\d)[\s'’](?=\d{3}(?!\d))/gu, "");
  return { sign, number: `${minus ? "-" : ""}${number}` };
};

/** How many numbers of a column have each currency, and the first one. It is "" for those that have none. */
export type Signs = Map<string, { count: number; readonly first: string }>;

/** If only a few have none, somebody has typed them without it. But 25 is not 25%. */
export const isOneCurrency = (signs: Signs) => {
  const [sign = "", ...others] = [...signs.keys()].filter(Boolean);
  const having = signs.get(sign)?.count ?? 0;
  const without = signs.get("")?.count ?? 0;
  const isEnough = sign === "%" ? without === 0 : having > without;
  return others.length === 0 && isEnough;
};
/** Nothing if there is no currency. */
export const sayCurrencies = (signs: Signs) => {
  const [currency] = [...signs.keys()].filter((sign) => sign && sign !== "%");
  if (currency === undefined) {
    return "";
  }
  const all = Array.from(
    signs,
    ([sign, { count, first }]) =>
      `${sign ? `in ${sign}` : "with no sign"}: ${count}, first ${first}`,
  ).join(", ");
  if (!isOneCurrency(signs)) {
    return `${all}. Those with a sign are texts, so that no sum mixes them`;
  }
  return signs.has("") ? `${all}. A sum takes all as ${currency}` : all;
};
