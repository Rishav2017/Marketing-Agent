/**
 * One request to a research tool or its sign-in service. Ported from Reach Copilot
 * (reach_copilot/research/web.py), with one difference: the address is typed by a
 * Markie admin, not by a customer, so private addresses are allowed (a self-hosted
 * tool may sit on a private network). Addresses that the tool itself hands us, such
 * as its sign-in endpoints, go through the same check.
 */

export const MAX_ANSWER_BYTES = 4_000_000;

/** A failure whose message is safe to show to an admin. Never contains a token. */
export class ResearchToolError extends Error {
  name = "ResearchToolError";
  constructor(
    message: string,
    public retryable = false,
  ) {
    super(message);
  }
}

export type Answer = { status: number; headers: Headers; body: string; json(): Record<string, unknown> };
export type Fetch = typeof fetch;

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** https only. Plain http is accepted for this machine alone, for development and tests. */
export function checkAddress(address: string): URL {
  if (address.length > 2048 || !URL.canParse(address)) throw new ResearchToolError("That is not a web address.");
  const url = new URL(address);
  const local = url.protocol === "http:" && LOCAL.has(url.hostname) && process.env.NODE_ENV !== "production";
  if (url.protocol !== "https:" && !local) throw new ResearchToolError("The address must start with https://.");
  if (url.username || url.password) throw new ResearchToolError("The address must not contain a user name or password.");
  return url;
}

export async function exchange(
  method: "GET" | "POST",
  address: string,
  opts: { headers?: Record<string, string>; body?: string; timeoutMs?: number; fetch?: Fetch } = {},
): Promise<Answer> {
  const url = checkAddress(address);
  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(url, {
      method,
      headers: opts.headers,
      body: opts.body,
      // A redirect could lead anywhere, with our token in the request.
      redirect: "manual",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
  } catch (err) {
    const timedOut = (err as Error)?.name === "TimeoutError";
    throw new ResearchToolError(timedOut ? "It took too long to answer." : "It could not be reached.", true);
  }
  const body = await res.text().catch(() => "");
  if (body.length > MAX_ANSWER_BYTES) throw new ResearchToolError("Its answer is too large.");
  return {
    status: res.status,
    headers: res.headers,
    body,
    json() {
      try {
        const value: unknown = JSON.parse(body);
        return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    },
  };
}
