"use client";

import { PageHeader } from "@/components/page-header";
import { Breadcrumbs } from "@/components/shell/breadcrumbs";
import { ErrorState } from "@/components/ui/error-state";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { useSubredditApp } from "./data";
import { ExportCard } from "./export-card";
import { FaqList } from "./faq-list";
import { SettingsCard } from "./settings-card";

export function SubredditApp() {
  const { can, pagePath } = useOrganization();
  return (
    <>
      <Breadcrumbs
        parents={[{ label: "Integrations", href: pagePath("/integrations") }]}
        current="Subreddit app"
      />
      <PageHeader
        title="Subreddit app"
        description="Answers common questions in your own subreddit with words you approved, and leaves all others to your moderators."
      />
      {can("manage_integrations") ? (
        <Content />
      ) : (
        <ErrorState
          titleAs="h2"
          title="Only owners and admins can use this page"
          description="Ask one of them if you need a change."
        />
      )}
    </>
  );
}

function Content() {
  const { app, faqs, refresh } = useSubredditApp();
  const error = app.error ?? faqs.error;
  if (app.data && faqs.data) {
    return (
      <div className="flex flex-col gap-6">
        <p className="text-muted">
          The app is not in Reddit&rsquo;s app directory yet. It must pass Reddit&rsquo;s review before
          you can install it. You can prepare your answers now.
        </p>
        <SettingsCard app={app.data} onSaved={refresh} />
        <FaqList faqs={faqs.data.items} onChanged={refresh} />
        <ExportCard app={app.data} onExported={refresh} />
      </div>
    );
  }
  if (error) {
    return (
      <ErrorState
        titleAs="h2"
        title="The subreddit app could not be loaded"
        description={
          error instanceof ApiError ? describeError(error) : "Something went wrong. Please try again."
        }
        requestId={error instanceof ApiError ? error.requestId : null}
        retrying={app.isFetching || faqs.isFetching}
        onRetry={refresh}
      />
    );
  }
  return (
    <Loading label="Loading the subreddit app">
      <div className="flex flex-col gap-6">
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    </Loading>
  );
}
