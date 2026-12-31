/** X's limit for a post from an account without X Premium. */
export const X_MAX = 280;
/** What any link counts as, whatever its real length (X docs, "Counting characters"). */
const URL_WEIGHT = 23;

/** http(s) links, and bare addresses X would turn into links ("example.com/page"). */
export const X_LINK = /\bhttps?:\/\/[^\s]+|\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|co|ai|app|dev|me|so|in|uk|de|fr|ly|gg|tv|xyz|info|biz|us|ca|au)\b(?:\/[^\s]*)?/gi;

// Code points that count as one. Everything else (CJK and most other scripts) counts as two.
// These ranges are those of X's open-source twitter-text configuration, written from memory:
// the docs page itself only states "CJK counts as 2".
const light = (cp: number) => cp <= 4351 || (cp >= 8192 && cp <= 8205) || (cp >= 8208 && cp <= 8223) || (cp >= 8242 && cp <= 8247);
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * How long X counts a text: a link is 23, an emoji is 2, CJK characters are 2, the rest 1.
 * Used everywhere Markie decides whether a post fits, so the count a person sees is X's.
 */
export function xLength(text: string): number {
  let total = 0;
  const rest = text.normalize("NFC").replace(X_LINK, () => {
    total += URL_WEIGHT;
    return "";
  });
  for (const { segment } of segmenter.segment(rest)) {
    if (/\p{Extended_Pictographic}/u.test(segment)) total += 2;
    else for (const ch of segment) total += light(ch.codePointAt(0)!) ? 1 : 2;
  }
  return total;
}
