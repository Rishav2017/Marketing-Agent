import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { api, ApiError, onSignedOut } from "./client";
import { shouldRetry } from "./query-client";

const fetchMock = vi.fn<typeof fetch>();
const thing = z.object({ id: z.number() });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

function answer(status: number, body: unknown) {
  fetchMock.mockResolvedValue(Response.json(body, { status }));
}

async function failure(call: Promise<unknown>) {
  const error = await call.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe("requests", () => {
  it("reads from /api/v1 and leaves out empty query values", async () => {
    answer(200, { id: 1 });
    const result = await api.get("/things", thing, { query: { q: "a b", page: 0, tag: undefined } });
    expect(result).toEqual({ id: 1 });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/things?q=a+b&page=0");
  });

  it("repeats the name for each value of a list", async () => {
    answer(200, { id: 1 });
    await api.get("/things", thing, { query: { status: ["new", "saved"], tag: [] } });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/things?status=new&status=saved");
  });

  it("sends a file as it is", async () => {
    answer(201, { id: 3 });
    const file = new File(["%PDF"], "guide.pdf", { type: "application/pdf" });
    await api.post("/files", thing, file);
    const request = fetchMock.mock.calls[0][1];
    expect(request?.body).toBe(file);
    expect(request?.headers).toMatchObject({ "Content-Type": "application/octet-stream" });
  });

  it("sends JSON", async () => {
    answer(201, { id: 2 });
    await api.post("/things", thing, { name: "x" });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "POST",
      body: '{"name":"x"}',
      headers: { "Content-Type": "application/json" },
    });
  });

  it("accepts an answer with no content", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(api.delete("/things/1", z.undefined())).resolves.toBeUndefined();
  });
});

describe("errors", () => {
  it("carries the backend's code, message and request ID", async () => {
    answer(403, { error: { code: "forbidden", message: "Ask an owner.", request_id: "r1" } });
    expect(await failure(api.get("/things", thing))).toMatchObject({
      status: 403,
      code: "forbidden",
      message: "Ask an owner.",
      requestId: "r1",
    });
  });

  it("carries the refused fields and how long to wait", async () => {
    const fields = [{ field: "email", message: "Not valid." }];
    const error = { code: "validation_error", message: "Not valid.", request_id: null, fields };
    fetchMock.mockResolvedValue(
      Response.json({ error }, { status: 422, headers: { "Retry-After": "30" } }),
    );
    expect(await failure(api.get("/things", thing))).toMatchObject({
      fields,
      retryAfterSeconds: 30,
    });
  });

  it.each([
    [new Date(Date.now() + 60_000).toUTCString(), 60],
    ["soon", null],
  ])("understands Retry-After: %s", async (value, seconds) => {
    fetchMock.mockResolvedValue(
      new Response(null, { status: 429, headers: { "Retry-After": value } }),
    );
    const { retryAfterSeconds } = await failure(api.get("/things", thing));
    if (seconds === null) expect(retryAfterSeconds).toBeNull();
    else expect(Math.abs(retryAfterSeconds! - seconds)).toBeLessThanOrEqual(2);
  });

  it("reports a missing session, but not a wrong password", async () => {
    const listener = vi.fn();
    const stop = onSignedOut(listener);
    answer(401, { error: { code: "sign_in_failed", message: "Wrong." } });
    await failure(api.post("/auth/sign-in", thing));
    expect(listener).not.toHaveBeenCalled();
    answer(401, { error: { code: "sign_in_required", message: "Sign in first" } });
    await failure(api.get("/things", thing));
    expect(listener).toHaveBeenCalledOnce();
    stop();
  });

  it.each([
    ["another JSON shape", () => Response.json({ detail: [] }, { status: 422 }), 422],
    ["an HTML page", () => new Response("<h1>Bad gateway</h1>", { status: 502 }), 502],
    ["an empty body", () => new Response(null, { status: 500 }), 500],
  ])("tolerates %s", async (_, makeResponse, status) => {
    fetchMock.mockResolvedValue(makeResponse());
    expect(await failure(api.get("/things", thing))).toMatchObject({
      status,
      code: "unknown_error",
      requestId: null,
    });
  });

  it("reports a lost connection", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await failure(api.get("/things", thing))).toMatchObject({
      code: "network_error",
      status: null,
    });
  });

  it("refuses an answer that does not match the schema", async () => {
    answer(200, { id: "not a number" });
    expect(await failure(api.get("/things", thing))).toMatchObject({ code: "invalid_response" });
  });

  it("passes a cancelled request through unchanged", async () => {
    const reason = new DOMException("Cancelled", "AbortError");
    fetchMock.mockRejectedValue(reason);
    await expect(api.get("/things", thing, { signal: AbortSignal.abort() })).rejects.toBe(reason);
  });
});

it("retries only faults that may pass, and at most twice", () => {
  const error = (code: string, status?: number) => new ApiError({ code, message: "", status });
  expect(shouldRetry(0, error("network_error"))).toBe(true);
  expect(shouldRetry(1, error("unknown_error", 503))).toBe(true);
  expect(shouldRetry(2, error("unknown_error", 503))).toBe(false);
  expect(shouldRetry(0, error("forbidden", 403))).toBe(false);
  expect(shouldRetry(0, error("invalid_response", 200))).toBe(false);
});
