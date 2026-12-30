import type { Metadata } from "next";
import { Visibility } from "./visibility";

export const metadata: Metadata = { title: "AI visibility" };

export default function VisibilityPage() {
  return <Visibility />;
}
