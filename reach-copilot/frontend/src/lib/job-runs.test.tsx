import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useJobRun, type JobRun } from "./job-runs";

class FakeEventSource extends EventTarget {
  static readonly CLOSED = 2;
  static opened: FakeEventSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    super();
    FakeEventSource.opened.push(this);
  }

  connect() {
    this.readyState = 1;
    this.onopen?.();
  }

  send(run: JobRun) {
    this.dispatchEvent(new MessageEvent("run", { data: JSON.stringify(run) }));
  }

  fail(readyState: number) {
    this.readyState = readyState;
    this.onerror?.();
  }

  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
}

const fetchMock = vi.fn<typeof fetch>();

function aRun(changes: Partial<JobRun> = {}): JobRun {
  return {
    id: "r1",
    kind: "read_website",
    status: "running",
    step: null,
    done: null,
    total: null,
    error: null,
    started_by: null,
    result_id: null,
    created_at: "2026-12-28T10:00:00Z",
    started_at: null,
    finished_at: null,
    ...changes,
  };
}

function answer(run: JobRun) {
  fetchMock.mockImplementation(async () => Response.json(run));
}

function follow(runId: string | null = "r1") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => useJobRun("o1", runId), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const latest = () => FakeEventSource.opened.at(-1)!;

beforeEach(() => {
  vi.useFakeTimers();
  FakeEventSource.opened = [];
  fetchMock.mockReset();
  answer(aRun());
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.useRealTimers();
});

it("shows live changes without polling, and closes when the run finishes", async () => {
  const { result } = follow();
  await wait(0);
  await act(async () => latest().connect());
  expect(latest().url).toBe("/api/v1/organizations/o1/job-runs/r1/events");

  await act(async () => latest().send(aRun({ step: "reading_pages", done: 3, total: 20 })));
  await wait(20_000);
  expect(result.current).toMatchObject({ isLive: true, run: { step: "reading_pages", done: 3 } });
  expect(fetchMock).toHaveBeenCalledTimes(1);

  await act(async () => latest().send(aRun({ status: "succeeded", result_id: "p1" })));
  await wait(120_000);
  expect(result.current.run).toMatchObject({ status: "succeeded", result_id: "p1" });
  expect(latest().readyState).toBe(FakeEventSource.CLOSED);
  expect(FakeEventSource.opened).toHaveLength(1);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("does not let a slow older answer replace a newer event", async () => {
  let arrive = () => {};
  fetchMock.mockImplementation(
    (_url, init) =>
      new Promise((resolve, reject) => {
        arrive = () => resolve(Response.json(aRun({ step: "old" })));
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      }),
  );
  const { result } = follow();
  await wait(0);
  await act(async () => {
    latest().connect();
    latest().send(aRun({ step: "new" }));
  });
  arrive();
  await wait(0);
  expect(result.current.run?.step).toBe("new");
});

it("polls while the browser reconnects, and stops when it is back", async () => {
  const { result } = follow();
  await wait(0);
  await act(async () => latest().connect());
  await act(async () => latest().fail(0));
  answer(aRun({ step: "polled" }));
  await wait(3100);
  expect(result.current).toMatchObject({ isLive: false, run: { step: "polled" } });
  expect(FakeEventSource.opened).toHaveLength(1);

  await act(async () => latest().connect());
  fetchMock.mockClear();
  await wait(12_000);
  expect(result.current.isLive).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("polls after a refused stream, and tries a new stream later", async () => {
  const { result } = follow();
  await wait(0);
  await act(async () => latest().fail(FakeEventSource.CLOSED));
  await wait(29_000);
  expect(FakeEventSource.opened).toHaveLength(1);
  expect(fetchMock.mock.calls.length).toBeGreaterThan(5);

  await wait(1000);
  expect(FakeEventSource.opened).toHaveLength(2);

  answer(aRun({ status: "failed", error: { code: "website_blocked", message: "Blocked." } }));
  await wait(3100);
  expect(result.current.run?.error?.message).toBe("Blocked.");
  expect(latest().readyState).toBe(FakeEventSource.CLOSED);
});

it("replaces a connection that went silent", async () => {
  follow();
  await wait(0);
  await act(async () => latest().connect());
  await wait(30_000);
  await act(async () => latest().dispatchEvent(new Event("ping")));
  await wait(30_000);
  expect(FakeEventSource.opened).toHaveLength(1);

  await wait(10_000);
  expect(FakeEventSource.opened).toHaveLength(2);
  expect(FakeEventSource.opened[0].readyState).toBe(FakeEventSource.CLOSED);
});

it.each([401, 403, 404])("stops for good after a %s", async (status) => {
  fetchMock.mockImplementation(async () =>
    Response.json({ error: { code: "no", message: "No.", request_id: null } }, { status }),
  );
  const { result } = follow();
  await wait(120_000);
  expect(result.current.error).toMatchObject({ status });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(latest().readyState).toBe(FakeEventSource.CLOSED);
});

it("does nothing without a run, and stops when the page is left", async () => {
  follow(null);
  await wait(10_000);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(FakeEventSource.opened).toHaveLength(0);

  const { unmount } = follow();
  await wait(0);
  unmount();
  fetchMock.mockClear();
  await wait(120_000);
  expect(latest().readyState).toBe(FakeEventSource.CLOSED);
  expect(FakeEventSource.opened).toHaveLength(1);
  expect(fetchMock).not.toHaveBeenCalled();
});
