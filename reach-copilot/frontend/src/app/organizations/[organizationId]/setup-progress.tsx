import { Circle, CircleCheck } from "lucide-react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { linkClass } from "@/components/ui/link-class";
import { useOrganization } from "@/lib/organization";
import type { Setup } from "./overview-api";

const STEPS: Record<string, { title: string; text: string; path: string }> = {
  profile: {
    title: "Describe your product",
    text: "Start with your website. You check everything before it is saved.",
    path: "/setup",
  },
  searches: {
    title: "Choose what to search for",
    text: "Your keywords and competitors decide which threads are found.",
    path: "/settings/lists",
  },
  rules: {
    title: "Check the subreddit rules",
    text: "Replies are only drafted for a subreddit once its rules are confirmed.",
    path: "/policies",
  },
  identity: {
    title: "Add a posting identity",
    text: "Who posts the replies, and the line that says who they work for.",
    path: "/settings/identities",
  },
  team: {
    title: "Invite your team",
    text: "Optional. Choose who researches, reviews and publishes.",
    path: "/team",
  },
};

/** What this person can still set up. Shown until everything that is needed is there. */
export function SetupProgress({ setup }: { setup: Setup }) {
  const { pagePath } = useOrganization();
  const steps = setup.steps.filter(({ step }) => STEPS[step]);
  const needed = steps.filter(({ optional }) => !optional);
  const done = needed.filter((step) => step.done).length;
  if (setup.finished || done === needed.length) return null;
  return (
    <Card title="Finish your setup" description={`${done} of ${needed.length} steps done.`}>
      <ol className="flex flex-col gap-4">
        {steps.map(({ step, done: isDone }) => {
          const { title, text, path } = STEPS[step];
          const Icon = isDone ? CircleCheck : Circle;
          return (
            <li key={step} className="flex gap-3">
              <Icon
                aria-hidden
                className={`mt-0.5 size-4.5 shrink-0 ${isDone ? "text-success-ink" : "text-muted"}`}
              />
              <div className="flex min-w-0 flex-col gap-0.5">
                {isDone ? (
                  <p className="font-medium">
                    {title}
                    <span className="font-regular text-muted"> (done)</span>
                  </p>
                ) : (
                  <>
                    <Link href={pagePath(path)} className={`${linkClass} self-start`}>
                      {title}
                    </Link>
                    <p className="text-muted">{text}</p>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
