"use client";

import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { useToast } from "@/components/ui/toast";
import { api, ApiError } from "@/lib/api/client";
import { asSentence, describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { appSchema, type App } from "./data";

export function SettingsCard({ app, onSaved }: { app: App; onSaved: () => void }) {
  const { apiPath } = useOrganization();
  const toast = useToast();
  const [subreddit, setSubreddit] = useState(app.subreddit ?? "");
  const [moderates, setModerates] = useState(false);
  const [missing, setMissing] = useState(false);

  const save = useMutation({
    mutationFn: (enabled: boolean) =>
      api.put(apiPath("/subreddit-app"), appSchema, {
        enabled,
        subreddit: enabled ? subreddit : app.subreddit,
        we_moderate_it: enabled && moderates,
      }),
    onSuccess: ({ enabled }) => {
      setModerates(false);
      justSaved.current = true;
      toast({ tone: "success", title: `The subreddit app is ${enabled ? "on" : "off"}` });
      onSaved();
    },
  });

  // The pressed button is replaced by the other one, which takes over the keyboard focus.
  const button = useRef<HTMLButtonElement>(null);
  const justSaved = useRef(false);
  useEffect(() => {
    if (justSaved.current) button.current?.focus();
    justSaved.current = false;
  }, [app.enabled]);

  function turnOn(event: FormEvent) {
    event.preventDefault();
    setMissing(!moderates);
    if (moderates) save.mutate(true);
  }

  const problem = save.error instanceof ApiError ? save.error : null;
  const nameProblem = problem?.fields.find(({ field }) => field === "subreddit");

  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-2">
          Your subreddit
          <Badge tone={app.enabled ? "success" : "neutral"}>{app.enabled ? "On" : "Off"}</Badge>
        </span>
      }
      description="Only for a subreddit that your organization moderates itself."
    >
      {app.enabled ? (
        <>
          <p className="wrap-anywhere">
            r/{app.subreddit}. Every answer says that it comes from an app run by {app.operator}.
          </p>
          <p className="text-muted">
            Turning this off here does not stop an app that is already installed. To stop it, choose
            &ldquo;FAQ app: pause now&rdquo; in your subreddit&rsquo;s menu.
          </p>
          <div>
            <Button
              ref={button}
              variant="secondary"
              loading={save.isPending}
              onClick={() => save.mutate(false)}
            >
              Turn off
            </Button>
          </div>
        </>
      ) : (
        <form noValidate className="flex max-w-form flex-col gap-4" onSubmit={turnOn}>
          <FormField label="Subreddit" error={nameProblem && asSentence(nameProblem.message)}>
            <Input
              placeholder="r/yourcompany"
              value={subreddit}
              onChange={(event) => setSubreddit(event.target.value)}
            />
          </FormField>
          <Checkbox
            label="Our organization moderates this subreddit"
            checked={moderates}
            onCheckedChange={setModerates}
            error={missing && !moderates ? "Confirm this to turn it on." : undefined}
          />
          <div>
            <Button ref={button} type="submit" loading={save.isPending}>
              Turn on
            </Button>
          </div>
        </form>
      )}
      {problem && !nameProblem && <Notice tone="danger">{describeError(problem)}</Notice>}
    </Card>
  );
}
