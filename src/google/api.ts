export class GoogleApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** One authenticated Google API call. The token is only ever sent in the header. */
export async function googleJson<T>(
  accessToken: string,
  url: string,
  body?: unknown,
  doFetch: typeof fetch = fetch,
): Promise<T> {
  const res = await doFetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${accessToken}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
  if (!res.ok) {
    throw new GoogleApiError(res.status, `Google API ${res.status}: ${String(json.error?.message ?? "request failed").slice(0, 300)}`);
  }
  return json as T;
}
