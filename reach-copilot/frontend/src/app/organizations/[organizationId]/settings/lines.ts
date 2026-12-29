/** The texts typed one per line, without empty lines. */
export function toLines(text: string) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
