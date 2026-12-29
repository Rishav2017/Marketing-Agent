import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

// For every answer, files and /api included. src/proxy.ts adds the content policy to pages.
const securityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Cross-Origin-Opener-Policy": "same-origin",
};

export default function nextConfig(phase: string): NextConfig {
  const isDevelopment = phase === PHASE_DEVELOPMENT_SERVER;

  return {
    agentRules: false,
    experimental: {
      agentUpgrade: false,
      // Longer requests to /api would be cut off without an error. The backend accepts files of
      // up to 20 MB and refuses anything too long itself.
      proxyClientMaxBodySize: "25mb",
    },
    // The Dockerfile sets this, to get a small server in .next/standalone.
    output: process.env.REACH_STANDALONE ? "standalone" : undefined,
    // We only show icons, so the image resizer and its 30 MB library stay out.
    images: { unoptimized: true },
    outputFileTracingExcludes: {
      "next-server": ["node_modules/sharp/**", "node_modules/@img/**", "node_modules/@emnapi/**"],
    },
    cacheComponents: true,
    partialPrefetching: true,
    poweredByHeader: false,
    // Pages named *.dev.tsx exist only in the development server.
    pageExtensions: isDevelopment ? ["tsx", "ts", "dev.tsx"] : ["tsx", "ts"],
    headers: async () => [
      {
        source: "/:path*",
        headers: Object.entries(securityHeaders).map(([key, value]) => ({ key, value })),
      },
    ],
    turbopack: {
      // Without it, Next.js takes the folder above, which is another app, for the project.
      root: __dirname,
      rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } },
    },
  };
}
