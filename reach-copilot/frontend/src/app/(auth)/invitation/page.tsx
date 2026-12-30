import type { Metadata } from "next";
import { InvitationPage } from "./invitation";

export const metadata: Metadata = { title: "Your invitation" };

export default function Page() {
  return <InvitationPage />;
}
