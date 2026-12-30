"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { linkClass } from "@/components/ui/link-class";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { toolSchema, useResearchToolsKey } from "../research-tools";

/** Where a research tool's own sign-in page sends people back to. */
export function SignedIn() {
  const { apiPath, pagePath } = useOrganization();
  const client = useQueryClient();
  const queryKey = useResearchToolsKey();
  const router = useRouter();
  const parameters = useSearchParams();
  const toast = useToast();
  const code = parameters.get("code");
  const state = parameters.get("state");
  const [problem, setProblem] = useState<string | null>(null);
  const isSent = useRef(false);
  const integrations = pagePath("/integrations");

  useEffect(() => {
    // The code works once, and React may run this twice.
    if (!code || !state || isSent.current) return;
    isSent.current = true;
    api
      .post(apiPath("/research-tools/sign-in"), toolSchema, { code, state })
      .then(async (tool) => {
        toast({ tone: "success", title: `Signed in to ${tool.name}` });
        await client.invalidateQueries({ queryKey });
        router.replace(integrations);
      })
      .catch((error: ApiError) => setProblem(describeError(error)));
  }, [apiPath, client, code, integrations, queryKey, router, state, toast]);

  const refused = !code || !state ? "The tool did not sign you in. Nothing was changed." : null;
  return (
    <>
      <PageHeader title="Signing in" description="Connecting your research tool." />
      <Card>
        {(problem ?? refused) ? (
          <>
            <ErrorState
              titleAs="h2"
              title="The sign-in did not work"
              description={problem ?? refused ?? ""}
            />
            <p className="text-center">
              <Link href={integrations} className={linkClass}>
                Back to integrations
              </Link>
            </p>
          </>
        ) : (
          <Loading label="Finishing the sign-in">
            <Skeleton className="h-24 w-full" />
          </Loading>
        )}
      </Card>
    </>
  );
}
