import { createHash, randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { sidebarScript } from "@/components/shell/sidebar-script";
import { linkTokenScript } from "@/lib/auth/link-token-script";
import { themeScript } from "@/lib/theme-script";

/** Runs before each request: forwards /api to the backend and gives pages a content policy. */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname.startsWith("/api/")) {
    // Read here and not in next.config.ts, which would fix the address when building.
    const backend = process.env.REACH_BACKEND_URL || "http://127.0.0.1:8000";
    return NextResponse.rewrite(new URL(pathname + search, backend));
  }

  const nonce = randomBytes(16).toString("base64");
  const policy = contentPolicy(nonce);
  const headers = new Headers(request.headers);
  // Next.js finds the nonce in this request header and puts it on its own inline scripts.
  headers.set("Content-Security-Policy", policy);
  headers.set("x-nonce", nonce); // for app/layout.tsx
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = { matcher: "/((?!_next/static/|_next/image).*)" };

// Every script in the <head> of app/layout.tsx. A test compares the two.
const ownScripts = [linkTokenScript, themeScript, sidebarScript]
  .map((script) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`)
  .join(" ");

/** Browsers run and load only what this allows, even if someone manages to insert HTML. */
export function contentPolicy(nonce: string, isDevelopment = process.env.NODE_ENV === "development") {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' ${ownScripts}${isDevelopment ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' ${isDevelopment ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    // style="..." cannot run code. Components use it for sizes and positions.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
