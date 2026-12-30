import type { Metadata } from "next";
import { SignedIn } from "./signed-in";

// The address holds a one-time code, so it is not passed on to any other page.
export const metadata: Metadata = {
  title: "Signing in",
  referrer: "no-referrer",
};

export default function SignedInPage() {
  return <SignedIn />;
}
