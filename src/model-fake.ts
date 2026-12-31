import { MockLanguageModelV4 } from "ai/test";
import type { Brief, ClaimVerdicts, DraftOutput, ResearchFindings } from "./schemas";

export type FakeModelOptions = {
  /** Every thread rating fails, as when the model cannot be reached. */
  scoreUnavailable?: boolean;
  /** Tokens reported per call (input, output). */
  tokens?: { input: number; output: number };
  /** Override pieces of the scripted draft, e.g. to make SEO checks fail. */
  draft?: Partial<DraftOutput>;
  /**
   * How the scripted draft treats grounding:
   * - "fabricated": every attempt contains a statistic with no citation
   * - "fabricated-once": only the first attempt does; the revision is clean
   * - "dangling": a claim cites a Fact id that does not exist
   * - "unsupported": a claim cites a real Fact that does not say what the claim says
   */
  draftMode?: "grounded" | "fabricated" | "fabricated-once" | "dangling" | "unsupported";
  /** Research never reads a page, even when told to keep using tools. */
  researchSkipsPages?: boolean;
  /** Research adds a fact whose quote is not on the page. */
  researchInventsQuote?: boolean;
  brandVoice?: { passed: boolean; issues: string[] };
  /** Research never answers; it keeps calling tools until something stops it. */
  researchNeverFinishes?: boolean;
};

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * Scripted stand-in for a real model (MARKIE_MODEL_PROVIDER=fake, and tests).
 * It recognises which node is calling from the "[node:x]" tag in the system
 * prompt and returns a canned, schema-valid answer.
 */
export function createFakeModel(opts: FakeModelOptions = {}) {
  const tokens = opts.tokens ?? { input: 1000, output: 500 };
  let callId = 0;

  return new MockLanguageModelV4({
    doGenerate: async (call) => {
      const flat = JSON.stringify(call.prompt);
      const node = /\[node:(\w+)\]/.exec(flat)?.[1];
      const keyword = /Target keyword: ([^\\"<]+)/.exec(flat)?.[1]?.trim() ?? "the keyword";
      const sawToolResults = call.prompt.some((m) => m.role === "tool");
      const userText = call.prompt
        .filter((m) => m.role === "user")
        .flatMap((m) => (m.content as { type: string; text?: string }[]).map((c) => c.text ?? ""))
        .join("\n");
      const tagged = <T,>(tag: string): T | undefined => {
        const m = new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(userText);
        return m ? (JSON.parse(m[1]) as T) : undefined;
      };

      const text = (value: unknown) => [{ type: "text" as const, text: JSON.stringify(value) }];
      const toolCall = (toolName: string, input: unknown) => ({
        type: "tool-call" as const,
        toolCallId: `call_${++callId}`,
        toolName,
        input: JSON.stringify(input),
      });

      let content;
      let finish: "stop" | "tool-calls" = "stop";
      if (node === "research" && opts.researchNeverFinishes && call.toolChoice?.type === "none") {
        content = [{ type: "text" as const, text: "I still need more research." }];
      } else if (node === "research" && sawToolResults && call.toolChoice?.type === "required") {
        // Told to keep using tools: read the first page the stub SERP returns.
        finish = "tool-calls";
        content = opts.researchSkipsPages
          ? [toolCall("searchSerp", { keyword })]
          : [toolCall("fetchCompetitorPage", { url: `https://alpha-guides.example/${slugify(keyword)}` })];
      } else if (node === "research" && (opts.researchNeverFinishes || !sawToolResults)) {
        finish = "tool-calls";
        content = [toolCall("searchSerp", { keyword }), toolCall("getKeywordData", { keyword })];
      } else if (node === "research") {
        const sourceUrl = `https://alpha-guides.example/${slugify(keyword)}`;
        content = text({
          facts: [
            { sourceUrl, statement: "The guide covers the topic in five sections with examples.", quote: "explains the topic in five sections with examples" },
            { sourceUrl, statement: "It recommends starting with a clear goal and a named audience.", quote: "recommends starting with a clear goal and a named audience" },
            { sourceUrl, statement: "Reading the guide takes about 12 minutes.", quote: "Reading the guide takes about 12 minutes", value: "12" },
            ...(opts.researchInventsQuote
              ? [{ sourceUrl, statement: "The guide is used by 40,000 teams.", quote: "trusted by more than 40,000 teams worldwide", value: "40000" }]
              : []),
          ],
        } satisfies ResearchFindings);
      } else if (node === "brief") {
        content = text({
          workingTitle: `A practical guide to ${keyword}`,
          searchIntent: "informational",
          audience: "Practitioners new to the topic",
          angle: "Fill the gaps competitors leave: a worked example and a checklist.",
          targetWordCount: 600,
          outline: [
            { heading: `What ${keyword} is`, points: ["Definition", "Why it matters"] },
            { heading: "How to do it", points: ["Steps", "Worked example"] },
            { heading: "Checklist", points: ["Before", "After"] },
          ],
          keywordsToInclude: [keyword, `${keyword} checklist`],
        } satisfies Brief);
      } else if (node === "draft") {
        const facts = tagged<{ id: string; evidence: string }[]>("facts") ?? [];
        const idOf = (needle: string) => facts.find((f) => f.evidence.includes(needle))?.id;
        const sections = idOf("five sections");
        const goal = idOf("clear goal");
        const isRevision = userText.includes("<problems>");
        const mode = opts.draftMode ?? "grounded";

        const para = (n: number) => Array.from({ length: n }, () => "You can apply this step today and measure the result.").join(" ");
        const cited = (sentence: string, id: string | undefined) => (id ? [{ text: sentence, factIds: [id] }] : []);
        const s1 = "One competitor guide explains the topic in five sections with examples.";
        const s2 = "That guide recommends starting with a clear goal and a named audience.";

        const extra: { text: string; claims: { text: string; factIds: string[] }[] }[] = [];
        if (mode === "fabricated" || (mode === "fabricated-once" && !isRevision)) {
          extra.push({ text: "Studies show that 90% of teams skip this step entirely.", claims: [] });
        } else if (mode === "dangling") {
          const t = "A separate report describes the same approach in detail.";
          extra.push({ text: t, claims: [{ text: t, factIds: ["F999"] }] });
        } else if (mode === "unsupported") {
          const t = "UNSUPPORTED: that guide proves the method works for every team.";
          extra.push({ text: t, claims: cited(t, sections) });
        }

        content = text({
          title: `A practical guide to ${keyword}`,
          slug: slugify(`guide to ${keyword}`),
          metaDescription: `Learn ${keyword} with a worked example and a checklist you can use today.`.padEnd(60, "."),
          blocks: [
            { kind: "p", text: `This guide explains ${keyword} in plain terms. ${para(10)}`, claims: [] },
            { kind: "h2", text: `What ${keyword} is`, claims: [] },
            { kind: "p", text: `${s1} ${para(13)}`, claims: cited(s1, sections) },
            { kind: "h2", text: "How to do it", claims: [] },
            { kind: "p", text: `${s2} ${para(13)}`, claims: cited(s2, goal) },
            ...extra.map((e) => ({ kind: "p" as const, ...e })),
            { kind: "h2", text: "Checklist", claims: [] },
            { kind: "li", text: "Write down the goal before you start.", claims: [] },
            { kind: "li", text: "Name the audience in a single sentence.", claims: [] },
            { kind: "p", text: para(12), claims: [] },
          ],
          ...opts.draft,
        } satisfies DraftOutput);
      } else if (node === "claimcheck") {
        const claims = tagged<{ index: number; claim: string }[]>("claims") ?? [];
        content = text({
          claims: claims.map((c) => {
            const bad = c.claim.includes("UNSUPPORTED");
            return { index: c.index, supported: !bad, reason: bad ? "The evidence does not say this." : "Matches the evidence." };
          }),
          uncited: [],
        } satisfies ClaimVerdicts);
      } else if (node === "chat") {
        // The prompt is JSON. Answers from its counts; "suggest an article about X" offers one.
        const sent = JSON.parse(userText) as { board_total: number; open_suggestions: unknown[]; message: string };
        if (opts.scoreUnavailable) throw new Error("model unavailable");
        const about = /suggest an article about (.+)/i.exec(sent.message)?.[1]?.trim();
        const scan = /scan reddit for (.+)/i.exec(sent.message)?.[1]?.trim();
        content = text({
          reply: about || scan
            ? "I added that to your To Do list. It starts when you approve it there."
            : `The board holds ${sent.board_total} results and ${sent.open_suggestions.length} suggestions are waiting for you.`,
          suggestion: about
            ? { agent: "article", topic: about, keyword: about.toLowerCase(), domain: null, reason: "You asked for it." }
            : scan
              ? { agent: "reddit_scan", topic: null, keyword: sent.message.includes("NOKEYWORD") ? null : scan, domain: null, reason: "You asked for it." }
              : null,
        });
      } else if (node === "score") {
        // The prompt is JSON: { product, thread }. Rated from the title alone, so text
        // inside a thread cannot change the answer here either.
        const title = String((JSON.parse(userText) as { thread: { title: string } }).thread.title);
        if (opts.scoreUnavailable) throw new Error("model unavailable");
        if (title.includes("BROKEN")) {
          content = [{ type: "text" as const, text: JSON.stringify({ intent_type: "made_up", buyer_intent: 500 }) }];
        } else if (/recipe/i.test(title)) {
          content = text({ intent_type: "irrelevant", buyer_intent: 0, product_relevance: 0, problem_alignment: 0, audience_fit: 5, reason: "Not about anything the product does." });
        } else {
          content = text({ intent_type: "asking_for_recommendations", buyer_intent: 80, product_relevance: 70, problem_alignment: 60, audience_fit: 50, reason: "The writer asks which tool to use for a need the product covers." });
        }
      } else if (node === "linkedin" || node === "facebook" || node === "x") {
        // The prompt is JSON. The post is built from the task, tone and topic alone, so text in
        // the product or article fields cannot change what comes back here.
        const sent = JSON.parse(userText) as { task: string; tone: string; topic?: string | null; avoid?: string[]; current?: string; product: { name: string } };
        if (opts.scoreUnavailable) throw new Error("model unavailable");
        const topic = sent.topic ?? "what we learned building it";
        if (topic.includes("BROKEN")) {
          content = [{ type: "text" as const, text: JSON.stringify({ angle: "x", body: "too short" }) }];
        } else {
          const n = (sent.avoid?.length ?? 0) + 1;
          const stat = topic.includes("STAT") ? " Teams that do this ship 40% faster." : "";
          content = text({
            angle: sent.task === "rewrite" ? `Rewritten in a ${sent.tone} tone` : sent.task === "adapt" ? `Adapted for ${node}` : `Angle ${n} on ${topic}`,
            body: `${sent.task === "rewrite" ? "Said another way" : sent.task === "adapt" ? `Adapted from: ${(sent.current ?? "").slice(0, 60)}` : `Post ${n}`}, in a ${sent.tone} tone, about ${topic}.\n\nMost teams skip the plain step that matters, and pay for it later.${stat}\n\nThat is why we built ${sent.product.name}.`,
          });
        }
      } else if (node === "metaads") {
        // Built from the offer alone. BROKEN: nothing usable. STAT: a figure nobody gave.
        const sent = JSON.parse(userText) as { offer: string; product: { name: string } };
        if (opts.scoreUnavailable) throw new Error("model unavailable");
        const primary = "Got an app idea but no mobile team? Describe it in plain words and see a working app on your phone.";
        content = text(
          sent.offer.includes("BROKEN")
            ? { ads: [{ primaryText: "Too short.", headline: "x".repeat(40), description: "" }] }
            : {
                ads: [
                  { primaryText: primary, headline: "Build Your App From an Idea", description: "No mobile team needed" },
                  { primaryText: primary, headline: "build your app from an idea", description: "" },
                  { primaryText: "Short.", headline: "Too Short Above", description: "" },
                  { primaryText: `${sent.product.name} turns a prompt, a sketch or a screenshot into a mobile app you can open and test today.`, headline: "This headline is far too long for the feed", description: "" },
                  {
                    primaryText: sent.offer.includes("STAT") ? "Join 9,000 teams who turned a written idea into a working mobile app without hiring anyone." : "Skip the blank project. Start from a prompt and get an app you can run, change and ship.",
                    headline: "From Prompt to Working App",
                    description: "A description that is much too long to keep under the headline",
                  },
                  { primaryText: "See your idea running on a phone before you write a line of code. Start with one sentence.", headline: "See It on Your Phone", description: "" },
                  { primaryText: "A fourth variation that fits every length but is one more than a plan keeps for review.", headline: "One Too Many", description: "" },
                ].slice(0, 6),
              },
        );
      } else if (node === "adseeds") {
        const sent = JSON.parse(userText) as { offer: string };
        if (opts.scoreUnavailable) throw new Error("model unavailable");
        content = text({ seeds: sent.offer.includes("NOSEEDS") ? ["=+@"] : ["app builder", "Mobile App Maker!"] });
      } else if (node === "adplan") {
        // Built from the keyword numbers and the offer alone, so text inside a keyword cannot change what comes back.
        const sent = JSON.parse(userText) as { offer: string; keywords: { id: number }[]; product: { name: string } };
        const ids = sent.keywords.map((k) => k.id);
        const stat = sent.offer.includes("STAT") ? ["Trusted by 9,000 teams"] : [];
        content = text(
          sent.offer.includes("BROKEN")
            ? { groups: [{ name: "Nothing fits", keywordIds: [999], headlines: ["x".repeat(40)], descriptions: [] }], negatives: [] }
            : {
                groups: [
                  {
                    name: "App builder",
                    // 999 is not in the list, and the first id is claimed again by the next group.
                    keywordIds: [...ids.slice(0, 3), 999],
                    headlines: ["Build Your App From an Idea", "Build your app from an idea", `${sent.product.name} App Builder`, "This headline is far too long to fit in thirty characters", "See It Running on a Phone", ...stat],
                    descriptions: ["Describe your idea and get a working mobile app you can open on your phone.", "Start with a prompt, a sketch or a screenshot. Try it today.", "y".repeat(95)],
                  },
                  {
                    name: "Pricing",
                    keywordIds: [ids[0], ...ids.slice(3)],
                    headlines: ["Simple Plans for Every Team", "Compare Plans and Start", "Pick a Plan That Fits"],
                    descriptions: ["See what each plan includes and choose the one that fits your team.", "Compare plans side by side and get started in minutes."],
                  },
                  { name: "Too thin", keywordIds: [], headlines: ["One"], descriptions: ["Only one."] },
                ],
                negatives: ["jobs", "Free Download", "=evil()"],
              },
        );
      } else if (node === "checks") {
        content = text(opts.brandVoice ?? { passed: true, issues: [] });
      } else {
        throw new Error(`fake model: unknown node in prompt (${node})`);
      }

      return {
        content,
        finishReason: { unified: finish, raw: undefined },
        usage: {
          inputTokens: { total: tokens.input, noCache: tokens.input, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: tokens.output, text: tokens.output, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}
