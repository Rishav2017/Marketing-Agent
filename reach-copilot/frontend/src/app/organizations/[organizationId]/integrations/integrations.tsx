"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { z } from "zod";
import { LoadProblem } from "@/components/load-problem";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { linkClass } from "@/components/ui/link-class";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import { engineLook } from "../visibility/data";
import { ResearchTools } from "./research-tools";
import { useSubredditAppSettings } from "./subreddit-app/data";

const stateSchema = z.enum(["connected", "stand_in", "not_set_up"]);
type State = z.infer<typeof stateSchema>;

const integrationsSchema = z.object({
  services: z.array(z.object({ service: z.string(), state: stateSchema })),
  ai_engines: z.array(z.object({ engine: z.string(), state: stateSchema })),
});

const STATES = {
  connected: { label: "Connected", tone: "success" },
  stand_in: { label: "Offline stand-in", tone: "warning" },
  not_set_up: { label: "Not set up", tone: "neutral" },
} as const;

interface ServiceWords {
  name: string;
  /** What does not work without it. */
  without: string;
  /** What the stand-in does in its place. */
  standIn: string;
}

const SAMPLE_ANSWERS = "The stand-in gives made-up sample answers.";

const SERVICES: Record<string, ServiceWords> = {
  ai: {
    name: "AI",
    without:
      "Without it, nothing reads your website or subreddit rules for you, new threads get no score, and replies are not drafted or checked.",
    standIn: SAMPLE_ANSWERS,
  },
  google_search: {
    name: "Google search",
    without:
      "Ranking scans need it. Fresh scans use your research tools instead, if you connected any.",
    standIn: "The stand-in finds made-up sample threads.",
  },
  embeddings: {
    name: "Embeddings",
    without:
      "These find the passages of your knowledge base that fit a thread. Without them, the knowledge base does not work, and replies are not drafted.",
    standIn: "The stand-in compares words, not meaning, so it misses passages.",
  },
  email: {
    name: "Email",
    without:
      "Without it, nobody can sign up, reset a password or be invited, and notifications stay in the app.",
    standIn: "The stand-in sends nothing to anyone.",
  },
};

export function Integrations() {
  const { can } = useOrganization();
  return (
    <>
      <PageHeader
        title="Integrations"
        description="The outside services behind Reach Copilot, and what depends on each."
      />
      {can("manage_integrations") ? (
        <div className="flex flex-col gap-6">
          <ResearchTools />
          <OutsideServices />
          <SubredditAppCard />
        </div>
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

function OutsideServices() {
  const { id, apiPath } = useOrganization();
  const query = useQuery({
    queryKey: ["organizations", id, "integrations"],
    queryFn: ({ signal }) => api.get(apiPath("/integrations"), integrationsSchema, { signal }),
  });
  if (!query.data) {
    return query.error ? (
      <Card>
        <LoadProblem titleAs="h2" title="The services could not be loaded" query={query} />
      </Card>
    ) : (
      <Loading label="Loading the services">
        <Skeleton className="h-96 w-full" />
      </Loading>
    );
  }
  const { services, ai_engines: engines } = query.data;
  return (
    <>
      <Card
        title="Outside services"
        description="The owner of this installation sets their keys, so they cannot be entered here. Connected means set up; this page does not test the service."
      >
        <ul className="flex flex-col divide-y divide-line">
          {services.map(({ service, state }) => {
            const words = SERVICES[service];
            return (
              <Row
                key={service}
                name={words?.name ?? service}
                state={state}
                without={words?.without}
                standIn={words?.standIn}
              />
            );
          })}
        </ul>
      </Card>
      <Card
        title="AI engines"
        description="AI visibility checks ask these what they say about you. One that is not set up is left out of the checks."
      >
        <ul className="flex flex-col divide-y divide-line">
          {engines.map(({ engine, state }) => (
            <Row
              key={engine}
              name={engineLook(engine).name}
              state={state}
              standIn={SAMPLE_ANSWERS}
            />
          ))}
        </ul>
      </Card>
    </>
  );
}

function Row({
  name,
  state,
  without,
  standIn,
}: {
  name: string;
  state: State;
  without?: string;
  standIn?: string;
}) {
  const { label, tone } = STATES[state];
  return (
    <li className="flex flex-col gap-1 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{name}</h3>
        <Badge tone={tone}>{label}</Badge>
      </div>
      {without && <p className="max-w-prose text-muted">{without}</p>}
      {state === "stand_in" && <p className="max-w-prose">{standIn}</p>}
    </li>
  );
}

function SubredditAppCard() {
  const { pagePath } = useOrganization();
  const query = useSubredditAppSettings();
  const app = query.data;
  if (query.error && !app) {
    return (
      <Card>
        <LoadProblem titleAs="h2" title="The subreddit app could not be loaded" query={query} />
      </Card>
    );
  }
  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-2">
          Subreddit app
          {app && (
            <Badge tone={app.enabled ? "success" : "neutral"}>{app.enabled ? "On" : "Off"}</Badge>
          )}
        </span>
      }
      description="Answers common questions in a subreddit you moderate, with words you approved. It cannot be installed until it has passed Reddit’s review."
    >
      {app ? (
        <p className="wrap-anywhere">
          {app.enabled && `For r/${app.subreddit}. `}
          {app.faqs === 0
            ? "No answers yet."
            : `${app.approved_faqs} of ${app.faqs} ${app.faqs === 1 ? "answer" : "answers"} approved.`}
          {app.changed_since_export &&
            " The approved answers have changed since they were last prepared."}
        </p>
      ) : (
        <Loading label="Loading the subreddit app">
          <Skeleton className="h-5 w-48" />
        </Loading>
      )}
      <p>
        <Link href={pagePath("/integrations/subreddit-app")} className={linkClass}>
          Open the subreddit app
        </Link>
      </p>
    </Card>
  );
}
