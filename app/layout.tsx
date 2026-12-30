import type { Metadata } from "next";
import { cookies } from "next/headers";
import { THEME_COOKIE, readTheme } from "./theme";
import "./globals.css";

export const metadata: Metadata = { title: { default: "Markie", template: "%s · Markie" } };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = readTheme((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html lang="en" data-theme={theme}>
      <body>{children}</body>
    </html>
  );
}
