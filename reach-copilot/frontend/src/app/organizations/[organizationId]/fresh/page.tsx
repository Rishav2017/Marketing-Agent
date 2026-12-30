import type { Metadata } from "next";
import { FreshThreads } from "./fresh-threads";

export const metadata: Metadata = { title: "Fresh threads" };

export default function FreshPage() {
  return <FreshThreads />;
}
