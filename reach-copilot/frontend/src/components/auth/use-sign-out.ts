import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { signOut } from "@/lib/auth/session";

/** Signs out, and says so when that failed. */
export function useSignOut() {
  const client = useQueryClient();
  const toast = useToast();
  const [leaving, setLeaving] = useState(false);

  async function leave() {
    setLeaving(true);
    try {
      await signOut(client);
    } catch (error) {
      setLeaving(false);
      if (!(error instanceof ApiError)) throw error;
      toast({ tone: "error", title: "You are still signed in", description: describeError(error) });
    }
  }

  return { leaving, leave };
}
