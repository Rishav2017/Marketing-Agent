const count = new Intl.NumberFormat("en");
const megabytes = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

/** Storage is counted in bytes, everything else in pieces. */
export function amountOf(meter: string, value: number) {
  return meter === "knowledge_bytes"
    ? `${megabytes.format(value / 1_000_000)} MB`
    : count.format(value);
}
