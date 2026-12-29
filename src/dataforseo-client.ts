type Json = Record<string, unknown>;

export type DataForSeoAuth = {
  login: string;
  password: string;
  /** https://api.dataforseo.com, or https://sandbox.dataforseo.com for free dummy data. */
  baseUrl: string;
  fetch?: typeof fetch;
  /** Called with the USD cost DataForSEO reports for each request. */
  onCost?: (endpoint: string, costUsd: number) => void;
};

export class DataForSeoError extends Error {
  constructor(
    message: string,
    public code: number | undefined,
  ) {
    super(message);
  }
}

// 20000 = done, 20100 = task accepted (for endpoints that start background work).
const OK = [20000, 20100];

/** One DataForSEO call. Returns the first task. Errors never include credentials. */
export function createDataForSeoClient(cfg: DataForSeoAuth) {
  const doFetch = cfg.fetch ?? fetch;
  const auth = "Basic " + Buffer.from(`${cfg.login}:${cfg.password}`).toString("base64");

  return async function request(endpoint: string, task?: Json): Promise<{ id: string; result: Json[] }> {
    const res = await doFetch(`${cfg.baseUrl.replace(/\/$/, "")}/v3/${endpoint}`, {
      method: task ? "POST" : "GET",
      headers: { authorization: auth, "content-type": "application/json" },
      body: task ? JSON.stringify([task]) : undefined,
      // The SERP call takes over a minute when it resolves Google's redirect links.
      signal: AbortSignal.timeout(180_000),
    });
    let body: Json;
    try {
      body = (await res.json()) as Json;
    } catch {
      throw new Error(`DataForSEO ${endpoint}: HTTP ${res.status}, response was not JSON`);
    }
    const task0 = Array.isArray(body?.tasks) ? (body.tasks[0] as Json | undefined) : undefined;
    if (body?.status_code !== 20000 || !task0 || !OK.includes(task0.status_code as number)) {
      const code = task0?.status_code ?? body?.status_code;
      const message = String(task0?.status_message ?? body?.status_message ?? "").slice(0, 200);
      throw new DataForSeoError(
        `DataForSEO ${endpoint} failed (${String(code)}): ${message}`,
        typeof code === "number" ? code : undefined,
      );
    }
    cfg.onCost?.(endpoint, typeof task0.cost === "number" ? task0.cost : 0);
    const result = Array.isArray(task0.result) ? (task0.result.filter((r) => r && typeof r === "object") as Json[]) : [];
    return { id: String(task0.id ?? ""), result };
  };
}
