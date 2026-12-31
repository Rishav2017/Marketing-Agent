import { z } from "zod";

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  SUPABASE_URL: z.url(),
  SUPABASE_ANON_KEY: z.string().min(1),

  // "anthropic" calls the API with ANTHROPIC_API_KEY. "claudecode" shells out
  // to `claude -p`, using this machine's Claude Code login. "fake" is a
  // scripted model so the whole pipeline can run without either.
  MARKIE_MODEL_PROVIDER: z
    .preprocess((v) => (typeof v === "string" ? v.toLowerCase() : v), z.enum(["anthropic", "claudecode", "fake"]))
    .default("anthropic"),
  // For "claudecode", leave unset to use the CLI's default model.
  MARKIE_MODEL_ID: z.string().optional(),
  MARKIE_CLAUDE_CODE_BIN: z.string().default("claude"),
  ANTHROPIC_API_KEY: z.string().optional(),

  // Research and site-crawl data: "stub" is fake data; "dataforseo" calls the real API.
  MARKIE_RESEARCH_PROVIDER: z
    .preprocess((v) => (typeof v === "string" ? v.toLowerCase() : v), z.enum(["stub", "dataforseo"]))
    .default("stub"),
  DATAFORSEO_LOGIN: z.string().optional(),
  DATAFORSEO_PASSWORD: z.string().optional(),
  // Use https://sandbox.dataforseo.com for free dummy responses.
  DATAFORSEO_BASE_URL: z.url().default("https://api.dataforseo.com"),
  // Search market for SERP and keyword numbers. 2840 = United States.
  MARKIE_SEO_LOCATION_CODE: z.coerce.number().int().positive().default(2840),
  MARKIE_SEO_LANGUAGE_CODE: z.string().default("en"),

  // Google connection (Search Console + Analytics). All three are needed to enable it.
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  // 32 random bytes, base64. Encrypts stored Google refresh tokens.
  MARKIE_ENCRYPTION_KEY: z.string().optional(),
  // LinkedIn direct posting. Both are needed, with MARKIE_ENCRYPTION_KEY, to offer "Connect LinkedIn".
  LINKEDIN_CLIENT_ID: z.string().optional(),
  LINKEDIN_CLIENT_SECRET: z.string().optional(),
  // Practice mode for trying direct posting without a LinkedIn app: connecting and posting are
  // simulated and nothing is sent to LinkedIn. Ignored in production. Needs MARKIE_ENCRYPTION_KEY.
  MARKIE_LINKEDIN_PRACTICE: z.enum(["true", "false"]).default("false"),
  // Most posts one person may send to LinkedIn through Markie in 24 hours.
  MARKIE_LINKEDIN_DAILY_POSTS: z.coerce.number().int().min(1).max(20).default(3),
  // Facebook direct posting to a Page. Both are needed, with MARKIE_ENCRYPTION_KEY, to offer "Connect Facebook".
  FACEBOOK_APP_ID: z.string().optional(),
  FACEBOOK_APP_SECRET: z.string().optional(),
  // The Graph API version requests are sent to.
  FACEBOOK_GRAPH_VERSION: z.string().regex(/^v\d{1,3}\.\d$/).default("v27.0"),
  // Practice mode for trying direct posting without a Facebook app: connecting and posting are
  // simulated and nothing is sent to Facebook. Ignored in production. Needs MARKIE_ENCRYPTION_KEY.
  MARKIE_FACEBOOK_PRACTICE: z.enum(["true", "false"]).default("false"),
  // Most posts one organisation may send to its Facebook Page through Markie in 24 hours.
  MARKIE_FACEBOOK_DAILY_POSTS: z.coerce.number().int().min(1).max(20).default(5),
  // X (Twitter) direct posting. Both are needed, with MARKIE_ENCRYPTION_KEY, to offer "Connect X".
  // From an X developer app with OAuth 2.0 turned on (a confidential client).
  X_CLIENT_ID: z.string().optional(),
  X_CLIENT_SECRET: z.string().optional(),
  // Practice mode for trying direct posting without an X app: connecting and posting are
  // simulated and nothing is sent to X. Ignored in production. Needs MARKIE_ENCRYPTION_KEY.
  MARKIE_X_PRACTICE: z.enum(["true", "false"]).default("false"),
  // Most posts one person may send to X through Markie in 24 hours. X charges for each one.
  MARKIE_X_DAILY_POSTS: z.coerce.number().int().min(1).max(20).default(5),
  // Sending an approved ads plan to Google Ads as a paused campaign. Uses GOOGLE_CLIENT_ID and
  // GOOGLE_CLIENT_SECRET, with MARKIE_ENCRYPTION_KEY. The Google Ads API version requests go to:
  GOOGLE_ADS_API_VERSION: z.string().regex(/^v\d{1,3}$/).default("v26"),
  // Practice mode for trying it without any Google setup: connecting, checking and sending are
  // simulated and nothing is sent to Google. Ignored in production. Needs MARKIE_ENCRYPTION_KEY.
  MARKIE_GOOGLE_ADS_PRACTICE: z.enum(["true", "false"]).default("false"),
  // The same for creating an approved Meta ad plan in a Meta ad account. Uses FACEBOOK_APP_ID and FACEBOOK_APP_SECRET.
  MARKIE_META_ADS_PRACTICE: z.enum(["true", "false"]).default("false"),
  // Most campaigns one organisation may send to Google Ads or Meta through Markie in 24 hours.
  MARKIE_ADS_DAILY_SENDS: z.coerce.number().int().min(1).max(20).default(5),
  // Public address of this app; the Google redirect URL is built from it.
  MARKIE_APP_URL: z.url().default("http://localhost:3000"),

  // Where "new threads" Reddit scans get recent threads from. "off": not offered. "stub": fake
  // data. "mcp": the research tool a Markie admin connects at /admin/research-tool (Dialog's
  // hosted server, or any MCP server). "custom": your own source in src/tools/thread-research.ts.
  MARKIE_THREAD_SOURCE: z
    .preprocess((v) => (typeof v === "string" ? v.toLowerCase() : v), z.enum(["off", "stub", "mcp", "custom"]))
    .default("off"),
  // Comma-separated emails of the people who may set up platform-wide things such as the research tool.
  MARKIE_ADMIN_EMAILS: z.string().default(""),
  // Most research-tool searches one organisation may run in 24 hours: the tool's account is shared by all.
  MARKIE_RESEARCH_DAILY_SEARCHES: z.coerce.number().int().min(1).default(60),

  // Most paid domain lookups (competitive analysis) one organisation may start in 24 hours.
  MARKIE_SEO_DAILY_LOOKUPS: z.coerce.number().int().min(1).default(20),
  // Most keywords one organisation may track. Each costs one deep Google search per check.
  MARKIE_SEO_MAX_KEYWORDS: z.coerce.number().int().min(1).max(500).default(25),

  // Most LinkedIn drafts one organisation may ask for in 24 hours. Each is one model call.
  MARKIE_LINKEDIN_DAILY_DRAFTS: z.coerce.number().int().min(1).default(15),
  // Most search-ad plans one organisation may ask for in 24 hours. Each is two model calls and one keyword lookup.
  MARKIE_ADS_DAILY_PLANS: z.coerce.number().int().min(1).default(5),
  // The same for Facebook drafts.
  MARKIE_FACEBOOK_DAILY_DRAFTS: z.coerce.number().int().min(1).default(15),
  // The same for X drafts.
  MARKIE_X_DAILY_DRAFTS: z.coerce.number().int().min(1).default(15),

  // Most pages one site audit may crawl.
  MARKIE_AUDIT_MAX_PAGES: z.coerce.number().int().min(1).max(5000).default(100),

  // Per-run budget. Prices are USD per million tokens for the configured model.
  MARKIE_MAX_MODEL_STEPS: z.coerce.number().int().positive().default(20),
  MARKIE_MAX_COST_USD: z.coerce.number().positive().default(2),
  MARKIE_RESEARCH_MAX_STEPS: z.coerce.number().int().min(2).default(8),
  MARKIE_PRICE_INPUT_PER_MTOK: z.coerce.number().nonnegative().default(3),
  MARKIE_PRICE_OUTPUT_PER_MTOK: z.coerce.number().nonnegative().default(15),

  // The brain: most model cost, in USD, all agents of one organisation may spend in 7 days.
  // Once reached, the brain starts nothing more until older spend ages out.
  MARKIE_BRAIN_WEEKLY_COST_USD: z.coerce.number().positive().default(20),

  MARKIE_STUB_CMS_DIR: z.string().default(".stub-cms"),
});
export type Env = z.infer<typeof Env>;

let cached: Env | undefined;

export function env(): Env {
  if (!cached) {
    const parsed = Env.safeParse(process.env);
    if (!parsed.success) {
      // Report which variables are wrong, never their values.
      const names = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
      throw new Error(`Invalid or missing environment variables: ${names}`);
    }
    if (parsed.data.MARKIE_MODEL_PROVIDER === "anthropic" && !parsed.data.ANTHROPIC_API_KEY) {
      throw new Error("ANTHROPIC_API_KEY is required when MARKIE_MODEL_PROVIDER=anthropic");
    }
    if (
      parsed.data.MARKIE_RESEARCH_PROVIDER === "dataforseo" &&
      !(parsed.data.DATAFORSEO_LOGIN && parsed.data.DATAFORSEO_PASSWORD)
    ) {
      throw new Error("DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD are required when MARKIE_RESEARCH_PROVIDER=dataforseo");
    }
    if (parsed.data.MARKIE_THREAD_SOURCE === "mcp" && !parsed.data.MARKIE_ENCRYPTION_KEY) {
      throw new Error("MARKIE_ENCRYPTION_KEY is required when MARKIE_THREAD_SOURCE=mcp");
    }
    cached = parsed.data;
  }
  return cached;
}

const SECRET_NAME = /(KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL)/i;

/** Safe-to-log view of a config object: secret-looking keys are masked. */
export function redact(config: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(config).map(([k, v]) => [k, SECRET_NAME.test(k) && v ? "[redacted]" : v]),
  );
}
