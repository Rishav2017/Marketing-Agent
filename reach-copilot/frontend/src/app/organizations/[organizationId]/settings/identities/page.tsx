import type { Metadata } from "next";
import { Identities } from "./identities";

export const metadata: Metadata = { title: "Posting identities" };

export default function IdentitiesPage() {
  return <Identities />;
}
