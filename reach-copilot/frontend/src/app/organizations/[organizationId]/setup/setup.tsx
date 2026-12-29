"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { ConfirmProfile } from "./confirm-profile";
import { useSaved, useSetupKeys, useSuggestion, type Saved, type Suggestion } from "./data";
import { DISCOVERY_LISTS, FACT_LISTS, SINGLE_FACTS } from "./fields";
import { ReadWebsite } from "./read-website";
import { WhatNext } from "./what-next";

export function Setup() {
  const { can } = useOrganization();
  const allowed = can("manage_settings") || can("manage_discovery");
  return (
    <div className="mx-auto max-w-prose">
      <PageHeader
        title="Setup"
        description="Tell Reach Copilot what you sell. You check everything before it is saved."
      />
      {allowed ? (
        <Steps />
      ) : (
        <Card>
          <EmptyState
            titleAs="h2"
            title="Your role cannot change the setup"
            description="Ask an Owner, Admin or Researcher of your organization to do this."
          />
        </Card>
      )}
    </div>
  );
}

/** Is there anything in it that this person can confirm? */
function hasSomethingFor(suggestion: Suggestion, mayChangeLists: boolean) {
  const profile = suggestion.result?.profile;
  if (!profile) return false;
  return (
    SINGLE_FACTS.some(({ name }) => profile.product[name]) ||
    FACT_LISTS.some(({ name }) => profile.product[name].length > 0) ||
    (mayChangeLists && DISCOVERY_LISTS.some(({ name }) => profile[name].length > 0))
  );
}

function Steps() {
  const { can, apiPath } = useOrganization();
  const keys = useSetupKeys();
  const queryClient = useQueryClient();
  const saved = useSaved();
  const suggestion = useSuggestion();
  // Kept as they were when the person started, so later answers cannot disturb their edits.
  const [review, setReview] = useState<{ saved: Saved; suggestion: Suggestion | null } | null>(null);
  const [done, setDone] = useState(false);

  const discard = useMutation<undefined, ApiError>({
    mutationFn: () => api.delete(apiPath("/profile-suggestion"), z.undefined()),
    onSuccess: async () => {
      await forgetSuggestion();
      setReview(null);
    },
  });

  async function forgetSuggestion() {
    await queryClient.cancelQueries({ queryKey: keys.suggestion });
    queryClient.setQueryData(keys.suggestion, null);
  }

  async function finish() {
    await forgetSuggestion();
    setReview(null);
    setDone(true);
    void queryClient.resetQueries({ queryKey: keys.saved });
    void queryClient.invalidateQueries({ queryKey: keys.organization });
  }

  if (done) return <WhatNext onBack={() => setDone(false)} />;

  if (review) {
    return (
      <ConfirmProfile
        key={review.suggestion?.id ?? "by-hand"}
        saved={review.saved}
        suggestion={review.suggestion}
        onDone={finish}
        onStartOver={() => (review.suggestion ? discard.mutate() : setReview(null))}
        startingOver={discard.isPending}
        startOverProblem={discard.error && describeError(discard.error)}
        onLoadLatest={() => {
          void queryClient.resetQueries({ queryKey: keys.saved });
          // Whoever saved the newer version may have used up the suggestion too.
          void queryClient.resetQueries({ queryKey: keys.suggestion });
          setReview(null);
        }}
      />
    );
  }

  if (saved.isError && !saved.data) {
    const error = saved.error as ApiError;
    return (
      <Card>
        <ErrorState
          titleAs="h2"
          title="Your setup could not be loaded"
          description={describeError(error)}
          requestId={error.requestId}
          onRetry={() => void saved.refetch()}
          retrying={saved.isFetching}
        />
      </Card>
    );
  }
  if (!saved.data || suggestion.isPending) {
    return (
      <Card>
        <Loading label="Loading your setup">
          <div className="flex flex-col gap-3">
            <Skeleton className="h-6 w-40" />
            <Skeleton className="h-9 w-full" />
          </div>
        </Loading>
      </Card>
    );
  }

  const found = suggestion.data;
  if (found?.status === "ready" && hasSomethingFor(found, can("manage_discovery"))) {
    setReview({ saved: saved.data, suggestion: found });
    return null;
  }
  return (
    <ReadWebsite
      saved={saved.data}
      suggestion={found ?? null}
      connectionLost={suggestion.isError}
      onByHand={() => setReview({ saved: saved.data, suggestion: null })}
      onStop={() => discard.mutate()}
      stopping={discard.isPending}
      stopProblem={discard.error && describeError(discard.error)}
    />
  );
}
