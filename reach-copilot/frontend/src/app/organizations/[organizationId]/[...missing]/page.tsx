import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const metadata: Metadata = { title: "Page not found" };

/** Next.js shows unknown addresses without this layout. This keeps them inside the app. */
export default function MissingPage() {
  notFound();
}
