import { describe, expect, it } from "vitest";
import { containsQuote, mustCite, normalize, numbersIn } from "@/src/grounding";

describe("normalize", () => {
  it("evens out whitespace, case, quotes and dashes", () => {
    expect(normalize("  The  “Pro”\n plan — it’s   GOOD ")).toBe('the "pro" plan - it\'s good');
  });

  it("treats number, price and percent formats as equal", () => {
    expect(normalize("1,000")).toBe(normalize("1000"));
    expect(normalize("1,250,000 users")).toBe("1250000 users");
    expect(normalize("10 percent")).toBe(normalize("10%"));
    expect(normalize("10 per cent")).toBe("10%");
    expect(normalize("10 %")).toBe("10%");
    expect(normalize("5 dollars")).toBe(normalize("$5"));
    expect(normalize("USD 5")).toBe("$5");
    expect(normalize("$ 5.00")).toBe("$5");
    expect(normalize("$5.50")).toBe("$5.50");
  });
});

describe("containsQuote", () => {
  const page = "Plans start at  $1,000 per year,\nwhich is 10 percent less than last year.";
  it("finds a quote despite formatting differences", () => {
    expect(containsQuote(page, "plans start at 1000 dollars per year, which is 10% less")).toBe(true);
  });
  it("rejects a quote that is not there, and one too short to mean anything", () => {
    expect(containsQuote(page, "Plans start at $2,000 per year")).toBe(false);
    expect(containsQuote(page, "per year")).toBe(false);
  });
});

describe("numbersIn / mustCite", () => {
  it("extracts figures in canonical form and ignores digits inside names", () => {
    expect(numbersIn("It costs 20 dollars, up 5 percent, for 1,200 users of Base44 and GPT-4.")).toEqual(["$20", "5%", "1200"]);
  });
  it("ignores list numbering", () => {
    expect(mustCite("Step 3: review the outline. Option 2 is slower to set up. Example 1: a how-to article.")).toEqual([]);
  });
  it("does not mistake ordinary wording for a comparison or superlative", () => {
    for (const s of [
      "Each one narrows the scope a little more, so the writer ends up with a clear target rather than a vague one.",
      "Put them at the top of the brief.",
      "Do the first step before anything other than planning.",
      "Use it more often.",
    ]) expect(mustCite(s), s).toEqual([]);
  });
  it("ignores exempt keyword phrases, longest first", () => {
    expect(mustCite("Best content brief tools", ["content brief", "best content brief tools"])).toEqual([]);
    expect(mustCite("The best content brief tools", ["content brief"]).map((t) => t.match)).toEqual(["best"]);
  });
  it("flags years, counts, superlatives and comparisons", () => {
    expect(mustCite("Launched in 2021 with 50k users.").map((t) => t.match)).toEqual(["2021", "50k"]);
    expect(mustCite("The leading option, cheaper than most.").map((t) => t.kind)).toEqual(["superlative", "superlative"]);
  });
});
