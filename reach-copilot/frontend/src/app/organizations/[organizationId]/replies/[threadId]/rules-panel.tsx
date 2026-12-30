import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { FormField } from "@/components/ui/form-field";
import { linkClass } from "@/components/ui/link-class";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatDate } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import { replySchema, useReplyAddress, type Reply } from "../reply-api";

interface RulesPanelProps {
  threadId: string;
  reply: Reply;
  community: string | null;
  /** Choosing somebody else then ends the approval. */
  isApproved: boolean;
}

export function RulesPanel({ threadId, reply, community, isApproved }: RulesPanelProps) {
  const { pagePath } = useOrganization();
  const { policy } = reply;
  return (
    <Card
      title="Rules and posting"
      description={
        policy.last_reviewed_at
          ? `The policy in force, reviewed on ${formatDate(policy.last_reviewed_at)}.`
          : "No policy is confirmed for this subreddit yet."
      }
    >
      {policy.last_reviewed_at && (
        <>
          <dl className="flex flex-col gap-3">
            <Rule name="AI drafts" allowed={policy.mode === "draft"}>
              {policy.reason}
            </Rule>
            <Rule name="Naming your product" allowed={policy.may_mention_product}>
              {policy.promotional_thread &&
                `Only in the promotional thread: "${policy.promotional_thread}".`}
            </Rule>
            <Rule name="Links" allowed={policy.links_allowed} />
            <div>
              <dt className="font-medium">Disclosure</dt>
              <dd className="text-muted">
                {policy.always_disclose
                  ? "Every reply must say who you work for."
                  : "Say who you work for whenever you name your product or company."}
              </dd>
            </div>
          </dl>
          {policy.conditions.length > 0 && (
            <div className="flex flex-col gap-1">
              <h3 className="font-medium">Conditions to check yourself</h3>
              <p className="text-small text-muted">No automatic check judges these.</p>
              <ul className="flex list-disc flex-col gap-1 pl-5 wrap-anywhere">
                {policy.conditions.map((condition) => (
                  <li key={condition}>{condition}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {community && (
        <p>
          <Link href={pagePath(`/policies/${community.toLowerCase()}`)} className={linkClass}>
            All rules of r/{community}
          </Link>
        </p>
      )}
      <Posting threadId={threadId} reply={reply} isApproved={isApproved} />
    </Card>
  );
}

function Rule({ name, allowed, children }: { name: string; allowed: boolean; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <dt className="font-medium">{name}</dt>
      <dd className="flex flex-col items-start gap-1">
        <Badge tone={allowed ? "success" : "danger"}>{allowed ? "Allowed" : "Not allowed"}</Badge>
        {children && <span className="wrap-anywhere text-muted">{children}</span>}
      </dd>
    </div>
  );
}

const NOBODY = "nobody";

function Posting({ threadId, reply, isApproved }: Omit<RulesPanelProps, "community">) {
  const { can, pagePath } = useOrganization();
  const { reply: path, queryKey, refresh } = useReplyAddress(threadId);
  const queryClient = useQueryClient();
  const { poster, posters, policy } = reply;
  const change = useMutation<
    Reply,
    ApiError,
    { poster_id: string | null } | { in_promotional_thread: boolean }
  >({
    mutationFn: (body) => api.patch(path, replySchema, body),
    onSuccess: async (saved) => {
      await queryClient.cancelQueries({ queryKey: [...queryKey, "reply"] });
      queryClient.setQueryData([...queryKey, "reply"], saved);
      // The state of the approval may depend on it.
      void refresh();
    },
  });
  const mayEdit = can("edit_drafts");
  return (
    <div id="posting" className="flex scroll-mt-20 flex-col gap-3 border-t border-line pt-4">
      {mayEdit && posters.length > 0 ? (
        <FormField
          label="Who will post"
          hint={isApproved ? "The reply is approved for this person. A change ends that." : undefined}
          disabled={change.isPending}
        >
          <Select
            options={[
              { value: NOBODY, label: "Nobody yet" },
              ...posters.map(({ id, name, reddit_username: username }) => ({
                value: id,
                label: `${name} (u/${username})`,
              })),
            ]}
            value={poster?.id ?? NOBODY}
            onValueChange={(id) => change.mutate({ poster_id: id === NOBODY ? null : id })}
          />
        </FormField>
      ) : (
        <div>
          <h3 className="font-medium">Who will post</h3>
          <p className="wrap-anywhere text-muted">
            {poster ? `${poster.name} (u/${poster.reddit_username})` : "Nobody is chosen yet."}
          </p>
        </div>
      )}
      {posters.length === 0 && (
        <p className="text-muted">
          Nobody can post right now.{" "}
          {(can("manage_team") || can("publish_replies")) && (
            <Link href={pagePath("/settings/identities")} className={linkClass}>
              Set up a posting identity
            </Link>
          )}
        </p>
      )}
      {poster && (
        <div className="wrap-anywhere">
          <h3 className="font-medium">Their disclosure statement</h3>
          <p className="text-muted">{poster.disclosure}</p>
        </div>
      )}
      {policy.promotional_thread && (
        <Checkbox
          label="This thread is the promotional thread"
          hint={`The rules name it: "${policy.promotional_thread}".`}
          checked={reply.in_promotional_thread}
          disabled={!mayEdit || change.isPending}
          onCheckedChange={(checked) => change.mutate({ in_promotional_thread: checked })}
        />
      )}
      {change.error && <Notice tone="danger">{describeError(change.error)}</Notice>}
    </div>
  );
}
