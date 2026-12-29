import { createHash, randomBytes } from "node:crypto";
import { checkAddress, exchange, ResearchToolError, type Fetch } from "./http";

/**
 * Signing in to a research tool, the standard way for MCP servers (OAuth 2.1 with PKCE).
 * Ported from Reach Copilot (reach_copilot/research/signin.py).
 *
 * We register ourselves, send the admin to the tool's own sign-in page, and get a token
 * for a one-time code when they return. We never see their password.
 */

const SIGN_IN_LASTS_MS = 15 * 60_000;
// Refreshed this long before it ends, so that it does not end during a scan's search.
const EARLY_MS = 2 * 60_000;
const JSON_HEADERS = { accept: "application/json" };
const RETRYABLE = new Set([408, 425, 429]);

/** The tool's sign-in does not work with us, or was refused. */
export class SignInFailed extends ResearchToolError {
  name = "SignInFailed";
}

/** What lets us call the tool. Stored encrypted, never logged. */
export type ToolAccess = {
  token: string;
  refreshToken?: string;
  /** Milliseconds since 1970. */
  expiresAt?: number;
  tokenEndpoint?: string;
  clientId?: string;
  clientSecret?: string;
  resource?: string;
};

/** A sign-in that has started and waits for the admin to come back. */
export type PendingSignIn = {
  state: string;
  verifier: string;
  redirectUri: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  resource: string;
  expiresAt: number;
  startedBy: string;
};

type Service = Record<string, unknown>;

/** The page to send the admin to, and what to keep until they return. */
export async function begin(
  address: string,
  challenge: string,
  redirectUri: string,
  startedBy: string,
  fetcher?: Fetch,
): Promise<{ url: string; pending: PendingSignIn }> {
  const { resource, service } = await findService(address, challenge, fetcher);
  const client = await register(service, redirectUri, fetcher);
  const verifier = randomBytes(48).toString("base64url");
  const pending: PendingSignIn = {
    state: randomBytes(32).toString("base64url"),
    verifier,
    redirectUri,
    tokenEndpoint: endpoint(service, "token_endpoint"),
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    resource,
    expiresAt: Date.now() + SIGN_IN_LASTS_MS,
    startedBy,
  };
  const query = new URLSearchParams({
    response_type: "code",
    client_id: pending.clientId,
    redirect_uri: redirectUri,
    state: pending.state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource,
  });
  // Only what keeps us signed in. Never the person's name or email address.
  const scopes = Array.isArray(service.scopes_supported) ? service.scopes_supported : [];
  const wanted = ["openid", "offline_access"].filter((scope) => scopes.includes(scope));
  if (wanted.length) query.set("scope", wanted.join(" "));
  const page = endpoint(service, "authorization_endpoint");
  return { url: `${page}${page.includes("?") ? "&" : "?"}${query}`, pending };
}

export async function finish(pending: PendingSignIn, code: string, fetcher?: Fetch): Promise<ToolAccess> {
  return askToken(
    {
      token: "",
      tokenEndpoint: pending.tokenEndpoint,
      clientId: pending.clientId,
      clientSecret: pending.clientSecret,
      resource: pending.resource,
    },
    {
      grant_type: "authorization_code",
      code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
      resource: pending.resource,
    },
    fetcher,
  );
}

export const isEnding = (access: ToolAccess, now = Date.now()) =>
  access.expiresAt !== undefined && access.expiresAt - EARLY_MS <= now;

/** A new token for an old one. Throws SignInFailed when a person has to sign in again. */
export async function refresh(access: ToolAccess, fetcher?: Fetch): Promise<ToolAccess> {
  if (!access.refreshToken || !access.tokenEndpoint) throw new SignInFailed("The sign-in has ended.");
  const form: Record<string, string> = { grant_type: "refresh_token", refresh_token: access.refreshToken };
  if (access.resource) form.resource = access.resource;
  return askToken(access, form, fetcher);
}

async function askToken(known: ToolAccess, form: Record<string, string>, fetcher?: Fetch): Promise<ToolAccess> {
  form.client_id = known.clientId ?? "";
  if (known.clientSecret) form.client_secret = known.clientSecret;
  const answer = await exchange("POST", known.tokenEndpoint ?? "", {
    headers: { ...JSON_HEADERS, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
    fetch: fetcher,
  });
  if (RETRYABLE.has(answer.status) || answer.status >= 500) {
    throw new ResearchToolError("Its sign-in service is not answering.", true);
  }
  const given = answer.json();
  const token = given.access_token;
  // A token must be plain ASCII to go in a header.
  if (answer.status >= 400 || typeof token !== "string" || !token || /[^\x21-\x7e]/.test(token)) {
    throw new SignInFailed("The sign-in was not accepted.");
  }
  const lasts = given.expires_in;
  return {
    ...known,
    token,
    refreshToken: typeof given.refresh_token === "string" && given.refresh_token ? given.refresh_token : known.refreshToken,
    expiresAt: typeof lasts === "number" && Number.isFinite(lasts) ? Date.now() + lasts * 1000 : undefined,
  };
}

/** The address the token is for, and what the sign-in service says about itself. */
async function findService(address: string, challenge: string, fetcher?: Fetch) {
  const parts = new URL(address);
  const path = parts.pathname.replace(/\/$/, "");
  const named = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  const places = [`${parts.origin}/.well-known/oauth-protected-resource${path}`];
  // Only believed when it is on the tool's own host.
  if (named && URL.canParse(named) && new URL(named).host === parts.host) places.unshift(named);
  let about: Service = {};
  for (const place of places) {
    about = await read(place, fetcher);
    if (Object.keys(about).length) break;
  }
  const issuers = about.authorization_servers;
  const issuer = Array.isArray(issuers) && issuers.length ? String(issuers[0]) : parts.origin;
  if (!URL.canParse(issuer)) throw new SignInFailed("It asks for a sign-in, but does not say where.");
  const where = new URL(issuer);
  const issuerPath = where.pathname.replace(/\/$/, "");
  for (const place of [
    `${where.origin}/.well-known/oauth-authorization-server${issuerPath}`,
    `${where.origin}/.well-known/openid-configuration${issuerPath}`,
    `${where.origin}${issuerPath}/.well-known/openid-configuration`,
    `${parts.origin}/.well-known/oauth-authorization-server`,
  ]) {
    const service = await read(place, fetcher);
    if (service.token_endpoint && service.issuer === issuer) {
      return { resource: typeof about.resource === "string" && about.resource ? about.resource : address, service };
    }
  }
  throw new SignInFailed("It asks for a sign-in, but does not say where. Try an access key.");
}

async function read(place: string, fetcher?: Fetch): Promise<Service> {
  try {
    const answer = await exchange("GET", place, { headers: JSON_HEADERS, timeoutMs: 8000, fetch: fetcher });
    return answer.status === 200 ? answer.json() : {};
  } catch {
    return {};
  }
}

async function register(service: Service, redirectUri: string, fetcher?: Fetch) {
  if (!service.registration_endpoint) throw new SignInFailed("It does not let new apps sign in. Try an access key.");
  const answer = await exchange("POST", endpoint(service, "registration_endpoint"), {
    headers: { ...JSON_HEADERS, "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Markie",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
    fetch: fetcher,
  });
  const client = answer.json();
  if (![200, 201].includes(answer.status) || typeof client.client_id !== "string") {
    throw new SignInFailed("It did not let this app sign in. Try an access key.");
  }
  return {
    clientId: client.client_id,
    clientSecret: typeof client.client_secret === "string" ? client.client_secret : undefined,
  };
}

function endpoint(service: Service, name: string): string {
  try {
    return checkAddress(String(service[name] ?? "")).toString();
  } catch {
    throw new SignInFailed("Its sign-in service gave an address we cannot use.");
  }
}
