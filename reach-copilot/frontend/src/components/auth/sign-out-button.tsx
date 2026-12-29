"use client";

import { Button } from "@/components/ui/button";
import { useSignOut } from "./use-sign-out";

export function SignOutButton() {
  const { leaving, leave } = useSignOut();
  return (
    <Button variant="secondary" size="sm" loading={leaving} onClick={leave}>
      Sign out
    </Button>
  );
}
