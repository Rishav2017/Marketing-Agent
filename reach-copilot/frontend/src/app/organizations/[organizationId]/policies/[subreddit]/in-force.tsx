import type { ReactNode } from "react";
import { Attention } from "@/components/attention";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { formatDate } from "@/lib/format-date";
import type { SubredditView, Terms } from "../policy-api";
import { WHO_CONFIRMS } from "../wording";

interface InForceProps {
  view: SubredditView;
  mayConfirm: boolean;
  actions?: ReactNode;
}

/** What replies in this subreddit may do right now, in plain words. */
export function InForce({ view, mayConfirm, actions }: InForceProps) {
  const { current, terms, state, recheck_due_at: dueAt } = view;
  if (!current) {
    return (
      <Card title="What is allowed now">
        <Attention>
          <p className="font-medium">No confirmed policy: nothing can be drafted here.</p>
          <p>{mayConfirm ? "Confirm a policy to change that." : WHO_CONFIRMS}</p>
        </Attention>
      </Card>
    );
  }
  return (
    <Card
      title="What is allowed now"
      description={`Version ${current.version}, reviewed on ${formatDate(current.last_reviewed_at)} by ${current.confirmed_by ?? "a deleted account"}.`}
      actions={actions}
    >
      {state === "recheck_due" && dueAt && (
        <Attention>
          <p className="font-medium">A re-check has been due since {formatDate(dueAt)}.</p>
          <p>
            This policy stays in force until a new version is confirmed. Compare it with the rules on
            Reddit today.
            {!mayConfirm && ` ${WHO_CONFIRMS}`}
          </p>
        </Attention>
      )}
      <Allowed terms={terms} />
      {state === "confirmed" && dueAt && (
        <p className="text-small text-muted">Next re-check due on {formatDate(dueAt)}.</p>
      )}
    </Card>
  );
}

function Allowed({ terms }: { terms: Terms }) {
  if (terms.mode === "skip") {
    return (
      <Attention>
        <p className="font-medium">Do not reply in this subreddit.</p>
        <p>{terms.reason}</p>
      </Attention>
    );
  }
  return (
    <dl className="grid gap-4 sm:grid-cols-2">
      <Term name="AI drafts" allowed={terms.mode === "draft"}>
        {terms.reason}
      </Term>
      <Term
        name="Mentioning your product"
        allowed={terms.may_mention_product}
        limit={terms.mention_needs_promotional_thread ? "Promotional thread only" : undefined}
      >
        {terms.mention_needs_promotional_thread
          ? `Only in this thread: ${terms.promotional_thread}`
          : terms.may_mention_product
            ? "Under the conditions below, and always with disclosure."
            : "Help people without naming your product or company."}
      </Term>
      <Term name="Links" allowed={terms.links_allowed}>
        {terms.links_allowed
          ? "Under the conditions below. A link to your site counts as a mention."
          : "Write replies without links."}
      </Term>
      <div className="flex flex-col items-start gap-1">
        <dt className="font-medium">Disclosure</dt>
        <dd className="text-muted">
          {terms.always_disclose
            ? "Say who you work for in every reply."
            : "Say who you work for whenever you mention your product or company."}
        </dd>
      </div>
    </dl>
  );
}

interface TermProps {
  name: string;
  allowed: boolean;
  /** Shown in place of "Not allowed" when there is one exception. */
  limit?: string;
  children: ReactNode;
}

function Term({ name, allowed, limit, children }: TermProps) {
  return (
    <div className="flex flex-col items-start gap-1">
      <dt className="font-medium">{name}</dt>
      <dd className="flex flex-col items-start gap-1">
        <Badge tone={allowed ? "success" : limit ? "warning" : "danger"}>
          {allowed ? "Allowed" : (limit ?? "Not allowed")}
        </Badge>
        <span className="wrap-anywhere text-muted">{children}</span>
      </dd>
    </div>
  );
}
