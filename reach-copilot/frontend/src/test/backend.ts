import { vi } from "vitest";

interface Call {
  method: string;
  /** Without "/api/v1/organizations/<id>". */
  path: string;
  query: Record<string, string>;
  /** Sent as JSON, or else as it is, such as a file. */
  body: unknown;
}

/**
 * Stands in for an organization's endpoints. Each key is like "GET /keywords"; its function
 * gives the JSON answer, or a Response. Returns the calls made, in order.
 */
export function stubBackend(answers: Record<string, (call: Call) => unknown>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (address: string, init: RequestInit = {}) => {
    const url = new URL(address, "http://localhost");
    const call: Call = {
      method: init.method ?? "GET",
      path: url.pathname.replace(/^\/api\/v1\/organizations\/[^/]+/, ""),
      query: Object.fromEntries(url.searchParams),
      body: typeof init.body === "string" ? JSON.parse(init.body) : (init.body ?? undefined),
    };
    calls.push(call);
    const answer = answers[`${call.method} ${call.path}`];
    if (!answer) throw new Error(`No answer for ${call.method} ${call.path}`);
    const result = answer(call);
    return result instanceof Response ? result : Response.json(result);
  });
  return calls;
}

export function refusal(
  status: number,
  code: string,
  message: string,
  fields?: { field: string; message: string }[],
) {
  return Response.json({ error: { code, message, request_id: "request-1", fields } }, { status });
}
