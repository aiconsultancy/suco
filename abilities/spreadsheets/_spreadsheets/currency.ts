/**
 * A code such as EUR, what Excel and LibreOffice write in some countries, or a symbol as in € and US$. A cent is none,
 * and neither are Ft, R and TOP: `12 Ft` can be feet, and `R12.15` a version.
 */
const SIGN = new RegExp(
  String.raw`^(?!TOP$)(?:[A-Z]{0,3}(?!¢)\p{Sc}|${Intl.supportedValuesOf("currency").join("|")}|kr|zł|Kč|[Ll]ei|лв|грн|TL|RM|Rp|Rs|KSh|Php|CFA|SFr|S/|%)$`,
  "u",
);
/** A currency in front or behind, with a minus or brackets in any place. In a long text, a search could take minutes. */
const AMOUNT =
  /^(?=.{2,40}$)(?=.*[^\d\s.,()'’-])[\u200E\u200F]?[-(]?\s*(?<front>[^\d\s,()'’-]{0,4})\s*[-(]?\s*(?<digits>\d[\d.,\s'’]*?|-)(?:[.,]--)?\s*-?\s*(?<behind>[^\d\s,()'’-]{0,4})\s*\)?$/u;

/** "kr." and "kr" are the same. */
export const signOf = (text: string) => text.replace(/(?<=\p{L})\.$/u, "");

/** Take the currency out of a text: `-$5.00`, `$(5.00)` and "$5.00-" are -5.00 in $. Without one, the text stays. */
export const amountOf = (text: string) => {
  const none = { sign: "", number: text };
  const found = AMOUNT.exec(text)?.groups;
  if (!found) {
    return none;
  }
  const { front, digits = "", behind } = found;
  const sign = signOf(`${front}${behind}`);
  const others = text.replace(digits, "").replace(/[.,]--/u, "");
  const minus = others.replaceAll(/[^-()]/gu, "");
  // `PEN 12` can be a product. Real programs write `PEN 12.00`.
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

/** How many numbers of a column have this sign, and the row of the first one. It is "" for all without one. */
export interface Signed {
  readonly sign: string;
  readonly numbers: number;
  readonly first: number | null;
}
/**
 * The parts of a column that nothing may mix, or none if it is one, and what the notes say. An amount without a sign
 * is in the currency of the others: in accounting, often only the first and the last one have it. But 25 is not 25%.
 */
export const partsOf = (all: ReadonlyArray<Signed>, letters: string) => {
  const some = all.filter(({ numbers }) => numbers > 0);
  const signs = some.map(({ sign }) => sign);
  const [currency, ...others] = signs.filter((sign) => sign && sign !== "%");
  const isMixed =
    others.length > 0 || (signs.includes("%") && signs.length > 1);
  if (currency === undefined && !isMixed) {
    return { parts: [], what: "" };
  }
  const what = some
    .map(
      ({ sign, numbers, first }) =>
        `${sign ? `in ${sign}` : "with no sign"}: ${numbers}, first ${letters}${first}`,
    )
    .join(", ");
  const end = signs.includes("") ? `. A sum takes all as ${currency}` : "";
  return isMixed ? { parts: all, what } : { parts: [], what: what + end };
};
