import type { Metadata } from "next";
import { headers } from "next/headers";
import { Suspense, type ReactNode } from "react";
import { sidebarScript } from "@/components/shell/sidebar-script";
import { linkTokenScript } from "@/lib/auth/link-token-script";
import { isDemoSite } from "@/lib/demo-site";
import { themeScript } from "@/lib/theme-script";
import { latin, latinExt } from "./fonts";
import "./globals.css";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: { default: "Reach Copilot", template: "%s | Reach Copilot" },
  ...(isDemoSite() && { robots: { index: false, follow: false } }),
  description: "Find conversations your product can help with, and reply as yourself.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <Suspense>
      <Document>{children}</Document>
    </Suspense>
  );
}

async function Document({ children }: { children: ReactNode }) {
  // Reading a header means that pages are made when they are asked for, not at build time. Only
  // then can Next.js put the content policy's nonce on its own inline scripts. See src/proxy.ts.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" className={`${latin.variable} ${latinExt.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: linkTokenScript }} />
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <script dangerouslySetInnerHTML={{ __html: sidebarScript }} />
      </head>
      <body>
        {/* Keeps dialogs, menus and toasts above everything on the page. */}
        <div className="isolate">
          <Providers nonce={nonce}>{children}</Providers>
        </div>
      </body>
    </html>
  );
}
