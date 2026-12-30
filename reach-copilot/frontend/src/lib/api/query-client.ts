import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "./client";

const MAX_RETRIES = 2;

/** Retry only what may pass next time: no connection, or a fault on the server. */
export function shouldRetry(failureCount: number, error: Error) {
  if (failureCount >= MAX_RETRIES || !(error instanceof ApiError)) return false;
  return error.code === "network_error" || (error.status !== null && error.status >= 500);
}

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { staleTime: 30_000, retry: shouldRetry } },
  });
}
