import { useMutation, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { api, type ApiError } from "@/lib/api/client";
import { asSentence, describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { suggestionView, useSetupKeys, type Saved, type Suggestion } from "./data";
import { StepHeading } from "./step-heading";

interface ReadWebsiteProps {
  saved: Saved;
  suggestion: Suggestion | null;
  /** The last look at the suggestion failed. */
  connectionLost: boolean;
  onByHand: () => void;
  onStop: () => void;
  stopping: boolean;
  stopProblem: string | null;
}

export function ReadWebsite(props: ReadWebsiteProps) {
  const { saved, suggestion, onByHand } = props;
  if (suggestion?.status === "running") return <Reading {...props} suggestion={suggestion} />;

  const exists = saved.version > 0;
  return (
    <div className="flex flex-col gap-5">
      {exists && (
        <Card
          title="Your profile is saved"
          description={`Last changed on ${new Date(saved.updatedAt ?? "").toLocaleDateString(undefined, { dateStyle: "long" })}.`}
        >
          <div>
            <Button variant="secondary" onClick={onByHand}>
              Review and edit
            </Button>
          </div>
        </Card>
      )}
      {/* Suggestions this person can use open the next step, so these are someone else's to check. */}
      {suggestion?.status === "ready" && (
        <Notice tone="success">
          Suggested competitors, keywords, searches and subreddits are waiting for an Owner or
          Researcher to check. Reading the website again replaces them.
        </Notice>
      )}
      <Card
        title={exists ? "Read your website again" : "What is your website?"}
        description={
          exists
            ? "Nothing you saved changes until you check the new suggestions and confirm."
            : "We read a few public pages of it and suggest a profile. You check it before anything is saved."
        }
      >
        <AddressForm {...props} />
        {!exists && (
          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            <p className="text-muted">No website, or it cannot be read?</p>
            <Button variant="secondary" onClick={onByHand}>
              Enter it by hand
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}

function AddressForm({ saved, suggestion, connectionLost }: ReadWebsiteProps) {
  const { apiPath } = useOrganization();
  const queryClient = useQueryClient();
  const { suggestion: suggestionKey } = useSetupKeys();
  const failed = suggestion?.status === "failed" ? suggestion : null;
  const [address, setAddress] = useState(failed?.website_url ?? saved.websiteUrl ?? "");
  const [missing, setMissing] = useState(false);

  const start = useMutation<Suggestion, ApiError, string>({
    mutationFn: (website_url) =>
      api.post(apiPath("/profile-suggestion"), suggestionView, { website_url }),
    onSuccess: async (started) => {
      await queryClient.cancelQueries({ queryKey: suggestionKey });
      queryClient.setQueryData(suggestionKey, started);
    },
    // Someone else may have started one. Then this shows its progress.
    onError: ({ status }) => {
      if (status === 409) void queryClient.invalidateQueries({ queryKey: suggestionKey });
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = address.trim();
    setMissing(!text);
    if (text) start.mutate(text);
  }

  const badAddress = start.error?.status === 422;
  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      {failed?.error && !start.isPending && !start.error && (
        <Notice tone="danger">
          <p className="wrap-anywhere">
            {failed.website_url} could not be used. {asSentence(failed.error.message)}
          </p>
          <p>Try again, use another address, or enter your profile by hand.</p>
        </Notice>
      )}
      {start.error && !badAddress && <Notice tone="danger">{describeError(start.error)}</Notice>}
      {connectionLost && !start.error && (
        <Notice tone="danger">We could not check for suggestions made earlier.</Notice>
      )}
      <FormField
        label="Website address"
        hint="For example acme.com"
        error={
          missing
            ? "Enter your website address."
            : badAddress && start.error
              ? asSentence(start.error.message)
              : undefined
        }
      >
        <Input
          type="text"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={2048}
          value={address}
          onChange={(event) => setAddress(event.target.value)}
        />
      </FormField>
      <div>
        <Button type="submit" loading={start.isPending}>
          {failed ? "Try again" : "Read my website"}
        </Button>
      </div>
    </form>
  );
}

function Reading({
  suggestion,
  connectionLost,
  onByHand,
  onStop,
  stopping,
  stopProblem,
}: ReadWebsiteProps & { suggestion: Suggestion }) {
  const startedAt = new Date(suggestion.created_at).toLocaleTimeString(undefined, {
    timeStyle: "short",
  });
  return (
    <Card>
      <StepHeading>Reading your website</StepHeading>
      <div role="status" className="flex gap-3">
        <LoaderCircle aria-hidden className="mt-0.5 size-4.5 shrink-0 animate-spin text-muted" />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="wrap-anywhere">
            We are reading {suggestion.website_url} and preparing suggestions from it.
          </p>
          <p className="text-muted">
            Started at {startedAt}. It takes two minutes at most, and you can come back later.
          </p>
          {connectionLost && <p>The connection was lost. We keep trying.</p>}
        </div>
      </div>
      {stopProblem && <Notice tone="danger">{stopProblem}</Notice>}
      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" onClick={onByHand}>
          Enter it by hand instead
        </Button>
        <Button variant="ghost" loading={stopping} onClick={onStop}>
          Stop reading
        </Button>
      </div>
    </Card>
  );
}
