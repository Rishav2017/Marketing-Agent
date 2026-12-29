import { z } from "zod";

const API_ROOT = "/api/v1";

const errorBody = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    request_id: z.string().nullish(),
    fields: z.array(z.object({ field: z.string(), message: z.string() })).nullish(),
  }),
});

export interface FieldProblem {
  field: string;
  message: string;
}

/** The only error API calls throw, apart from the AbortError of a cancelled request. */
export class ApiError extends Error {
  override name = "ApiError";
  /** Backend error code, or "network_error", "invalid_response" or "unknown_error". */
  readonly code: string;
  /** HTTP status, or null when no response arrived. */
  readonly status: number | null;
  /** Quote this to support so the request can be found in the logs. */
  readonly requestId: string | null;
  /** Which submitted values were refused, and why. */
  readonly fields: readonly FieldProblem[];
  /** How long the server asked us to wait before trying again. */
  readonly retryAfterSeconds: number | null;

  constructor(details: {
    code: string;
    message: string;
    status?: number;
    requestId?: string | null;
    fields?: readonly FieldProblem[] | null;
    retryAfterSeconds?: number | null;
    cause?: unknown;
  }) {
    super(details.message, { cause: details.cause });
    this.code = details.code;
    this.status = details.status ?? null;
    this.requestId = details.requestId ?? null;
    this.fields = details.fields ?? [];
    this.retryAfterSeconds = details.retryAfterSeconds ?? null;
  }
}

type QueryValue = string | number | boolean | null | undefined;
/** A list repeats its name for each value. */
type Query = Record<string, QueryValue | readonly string[]>;

interface RequestOptions {
  query?: Query;
  signal?: AbortSignal;
}

function buildUrl(path: `/${string}`, query: Query = {}) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value === null || value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) params.append(name, String(one));
  }
  const search = params.toString();
  return `${API_ROOT}${path}${search ? `?${search}` : ""}`;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** The header holds seconds or a date. */
function readRetryAfter(response: Response) {
  const value = response.headers.get("Retry-After");
  if (!value) return null;
  const seconds = /^\d+$/.test(value) ? Number(value) : (Date.parse(value) - Date.now()) / 1000;
  return Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : null;
}

function errorFromResponse(response: Response, body: unknown) {
  const retryAfterSeconds = readRetryAfter(response);
  const parsed = errorBody.safeParse(body);
  if (parsed.success) {
    const { code, message, request_id: requestId, fields } = parsed.data.error;
    return new ApiError({
      code,
      message,
      status: response.status,
      requestId,
      fields,
      retryAfterSeconds,
    });
  }
  return new ApiError({
    code: "unknown_error",
    message: "Something went wrong. Please try again.",
    status: response.status,
    retryAfterSeconds,
  });
}

/** A 401 that means "wrong password", not "you are signed out". */
const SIGN_IN_FAILED = "sign_in_failed";

const signedOutListeners = new Set<() => void>();

/** Calls back whenever any request finds that nobody is signed in. */
export function onSignedOut(listener: () => void) {
  signedOutListeners.add(listener);
  return () => {
    signedOutListeners.delete(listener);
  };
}

async function request<Schema extends z.ZodType>(
  method: string,
  path: `/${string}`,
  schema: Schema,
  body: unknown,
  { query, signal }: RequestOptions = {},
): Promise<z.output<Schema>> {
  const isFile = body instanceof Blob;
  let response: Response;
  let data: unknown;
  try {
    response = await fetch(buildUrl(path, query), {
      method,
      signal,
      headers: {
        Accept: "application/json",
        ...(body !== undefined && {
          "Content-Type": isFile ? "application/octet-stream" : "application/json",
        }),
      },
      body: body === undefined ? undefined : isFile ? body : JSON.stringify(body),
    });
    data = await readJson(response);
  } catch (cause) {
    if (signal?.aborted) throw cause;
    throw new ApiError({
      code: "network_error",
      message: "Could not reach the server. Check your connection and try again.",
      cause,
    });
  }

  if (!response.ok) {
    const error = errorFromResponse(response, data);
    if (error.status === 401 && error.code !== SIGN_IN_FAILED) {
      signedOutListeners.forEach((listener) => listener());
    }
    throw error;
  }

  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ApiError({
      code: "invalid_response",
      message: "The server sent an unexpected answer. Please try again.",
      status: response.status,
      cause: result.error,
    });
  }
  return result.data;
}

/**
 * Calls to /api/v1. Each takes the Zod schema of the answer, which also gives the
 * return type. Use `z.undefined()` for endpoints that answer with no content.
 * A File or Blob as the body is sent as it is.
 */
export const api = {
  get: <S extends z.ZodType>(path: `/${string}`, schema: S, options?: RequestOptions) =>
    request("GET", path, schema, undefined, options),
  post: <S extends z.ZodType>(path: `/${string}`, schema: S, body?: unknown, options?: RequestOptions) =>
    request("POST", path, schema, body, options),
  put: <S extends z.ZodType>(path: `/${string}`, schema: S, body?: unknown, options?: RequestOptions) =>
    request("PUT", path, schema, body, options),
  patch: <S extends z.ZodType>(path: `/${string}`, schema: S, body?: unknown, options?: RequestOptions) =>
    request("PATCH", path, schema, body, options),
  delete: <S extends z.ZodType>(path: `/${string}`, schema: S, options?: RequestOptions) =>
    request("DELETE", path, schema, undefined, options),
};
