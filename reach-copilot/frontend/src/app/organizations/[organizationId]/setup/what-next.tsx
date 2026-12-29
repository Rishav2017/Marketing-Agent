import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { linkClass } from "@/components/ui/link-class";
import { useOrganization } from "@/lib/organization";
import { StepHeading } from "./step-heading";

export function WhatNext({ onBack }: { onBack: () => void }) {
  const { can, pagePath } = useOrganization();
  const steps = [
    {
      path: "/settings/identities",
      title: "Add a posting identity",
      text: "Who posts the replies, and the line that says who they work for. Replies cannot mention your product without it.",
      allowed: can("publish_replies") || can("manage_team"),
      who: "An Owner, Admin or Publisher can do this.",
    },
    {
      path: "/team",
      title: "Invite your team",
      text: "Choose who researches, reviews and publishes.",
      allowed: can("manage_team"),
      who: "An Owner or Admin can do this.",
    },
    {
      path: "/policies",
      title: "Check the subreddit rules",
      text: "Replies are only drafted for a subreddit once its rules are confirmed.",
      allowed: can("propose_policies") || can("approve_policies"),
      who: "An Owner, Admin or Researcher can do this.",
    },
  ];
  return (
    <Card>
      <StepHeading>Your profile is saved. What next?</StepHeading>
      <ol className="flex flex-col gap-4">
        {steps.map(({ path, title, text, allowed, who }) => (
          <li key={path} className="flex flex-col gap-0.5">
            {allowed ? (
              <Link href={pagePath(path)} className={`${linkClass} self-start`}>
                {title}
              </Link>
            ) : (
              <p className="font-medium">{title}</p>
            )}
            <p className="text-muted">
              {text}
              {!allowed && ` ${who}`}
            </p>
          </li>
        ))}
      </ol>
      <div>
        <Button variant="ghost" onClick={onBack}>
          Back to setup
        </Button>
      </div>
    </Card>
  );
}
