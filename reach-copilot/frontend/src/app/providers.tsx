"use client";

import { CSPProvider } from "@base-ui/react/csp-provider";
import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Announcer } from "@/lib/announce";
import { createQueryClient } from "@/lib/api/query-client";
import { watchSession } from "@/lib/auth/session";
import { showStoredTheme } from "@/lib/theme";

export function Providers({ children, nonce }: { children: ReactNode; nonce?: string }) {
  const [queryClient] = useState(createQueryClient);

  // React's development remount clears the attribute that the head script set.
  useLayoutEffect(showStoredTheme, []);

  useEffect(() => watchSession(queryClient), [queryClient]);

  return (
    <CSPProvider nonce={nonce}>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <ToastProvider>{children}</ToastProvider>
          <Announcer />
        </TooltipProvider>
      </QueryClientProvider>
    </CSPProvider>
  );
}
