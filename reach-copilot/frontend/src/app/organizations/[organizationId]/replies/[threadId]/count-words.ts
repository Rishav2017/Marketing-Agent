/**
 * The live count while typing. It follows the rule in replies/checks/words.py step by step, so
 * that it agrees with the count of the check after saving.
 */

const SLOT =
  /\[\s*add\s+your\s+own\s+experience\b[^[\]\n]{0,300}\]?|\badd\s+your\s+own\s+experience\s+here\b\]?/gi;

const INVISIBLE =
  /[\u{ad}\u{34f}\u{61c}\u{115f}\u{1160}\u{17b4}\u{17b5}\u{180b}-\u{180f}\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2060}-\u{206f}\u{2800}\u{3164}\u{fe00}-\u{fe0f}\u{feff}\u{ffa0}\u{fff9}-\u{fffb}\u{e0000}-\u{e0fff}]/gu;

const EAST_ASIAN =
  /[\u{3005}\u{3007}\u{3041}-\u{3096}\u{309d}-\u{309f}\u{30a1}-\u{30fa}\u{30fc}-\u{30ff}\u{31f0}-\u{31ff}\u{3400}-\u{4dbf}\u{4e00}-\u{9fff}\u{f900}-\u{faff}\u{ff66}-\u{ff9f}\u{20000}-\u{3ffff}]/gu;

const SOUTHEAST_ASIAN_RUN =
  /[\u{e01}-\u{e3a}\u{e40}-\u{e4e}\u{e81}-\u{ebd}\u{ec0}-\u{ece}\u{edc}-\u{edf}\u{1000}-\u{103f}\u{1050}-\u{108f}\u{1780}-\u{17d3}\u{17dc}\u{17dd}]+/gu;

const BREAKS = /[\s\u{0}-\u{1f}\u{7f}-\u{9f}\u{2014}\u{2015}\u{2026}]+|-{2,}|\.{2,}/u;

export function countWords(text: string) {
  const visible = text.replace(SLOT, " ").replace(INVISIBLE, "");
  let count = visible.match(EAST_ASIAN)?.length ?? 0;
  const spaced = visible.replace(EAST_ASIAN, " ").replace(SOUTHEAST_ASIAN_RUN, (run) => {
    count += Math.ceil((run.match(/\p{L}/gu)?.length ?? 0) / 3);
    return " ";
  });
  return count + spaced.split(BREAKS).filter((piece) => /[\p{L}\p{N}]/u.test(piece)).length;
}
