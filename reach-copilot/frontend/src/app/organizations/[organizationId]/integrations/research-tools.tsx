"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import { LoadProblem } from "@/components/load-problem";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogClose } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatMoment } from "@/lib/format-date";
import { leaveFor } from "@/lib/leave-for";
import { useOrganization } from "@/lib/organization";
import { useApiForm } from "@/lib/use-api-form";

export const toolSchema = z.object({
  id: z.string(),
  name: z.string(),
  address: z.string(),
  needs_sign_in: z.boolean(),
  last_worked_at: z.string().nullable(),
  problem: z.string().nullable(),
});
type Tool = z.infer<typeof toolSchema>;

const listSchema = z.object({
  items: z.array(toolSchema),
  // Null if the organization connects its own tools. Else whether the provided ones are ready.
  provided: z.boolean().nullable(),
});
const trialSchema = z.object({
  tool: toolSchema,
  found: z.number(),
  titles: z.array(z.string()),
});
/** We send people there, so nothing but a normal secure page is accepted. */
const signInSchema = z.object({ url: z.url({ protocol: /^https$/ }) });

const DIALOG = {
  name: "Dialog Reddit research",
  address: "https://mcp.dialog.tools/mcp",
};

export function useResearchToolsKey() {
  return ["organizations", useOrganization().id, "research-tools"];
}

/** They find threads for fresh scans. Connected by the organization, or provided for everyone. */
export function ResearchTools() {
  const { apiPath } = useOrganization();
  const queryKey = useResearchToolsKey();
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.get(apiPath("/research-tools"), listSchema, { signal }),
  });
  const tools = query.data?.items;
  const provided = query.data?.provided ?? null;
  if (provided !== null) return <ProvidedTools ready={provided} />;
  return (
    <Card
      title="Research tools"
      description="These find new Reddit threads for your fresh scans. The first one that works is used, so add a second in case the first stops."
      actions={tools && tools.length > 0 && <AddTool />}
    >
      {!tools ? (
        query.error ? (
          <LoadProblem title="The research tools could not be loaded" query={query} />
        ) : (
          <Loading label="Loading the research tools">
            <Skeleton className="h-24 w-full" />
          </Loading>
        )
      ) : (
        <>
          {tools.length > 0 && (
            <ol className="flex flex-col divide-y divide-line">
              {tools.map((tool, index) => (
                <ToolRow key={tool.id} tool={tool} isFirst={index === 0} />
              ))}
            </ol>
          )}
          {!tools.some(({ address }) => address === DIALOG.address) && <Suggestion />}
          {tools.length === 0 && <AddTool />}
        </>
      )}
    </Card>
  );
}

function ProvidedTools({ ready }: { ready: boolean }) {
  return (
    <Card
      title="Reddit search"
      description="Finds new Reddit threads for your fresh scans. It is included, so you have nothing to connect."
      actions={
        <Badge tone={ready ? "success" : "warning"}>{ready ? "Connected" : "Not available"}</Badge>
      }
    >
      {!ready && <p>It is not available at the moment. Fresh scans wait until it is back.</p>}
    </Card>
  );
}

function useSignIn() {
  const { apiPath } = useOrganization();
  return useMutation<z.infer<typeof signInSchema>, ApiError, string>({
    mutationFn: (id) => api.post(apiPath(`/research-tools/${id}/sign-in`), signInSchema),
    onSuccess: ({ url }) => leaveFor(url),
  });
}

function Suggestion() {
  const { apiPath } = useOrganization();
  const client = useQueryClient();
  const queryKey = useResearchToolsKey();
  const signIn = useSignIn();
  const add = useMutation<Tool, ApiError>({
    mutationFn: () => api.post(apiPath("/research-tools"), toolSchema, DIALOG),
    onSuccess: async (tool) => {
      if (tool.needs_sign_in) await signIn.mutateAsync(tool.id).catch(() => undefined);
      return client.invalidateQueries({ queryKey });
    },
  });
  const problem = add.error ?? signIn.error;
  return (
    <div className="flex flex-col items-start gap-3 rounded-control border border-line p-4">
      <h3 className="font-medium">{DIALOG.name}</h3>
      <p className="max-w-prose text-muted">
        A free service by Dialog that searches Reddit. It opens its own page, where you sign in.
        Your search words are sent to Dialog, which looks them up through Reddit.
      </p>
      <Button loading={add.isPending || signIn.isPending} onClick={() => add.mutate()}>
        Connect
      </Button>
      {problem && <Notice tone="danger">{describeError(problem)}</Notice>}
    </div>
  );
}

function stateOf({ needs_sign_in, problem, last_worked_at }: Tool) {
  if (needs_sign_in) return { label: "Sign-in needed", tone: "warning" } as const;
  if (problem) return { label: "Not working", tone: "danger" } as const;
  if (last_worked_at) return { label: "Working", tone: "success" } as const;
  return { label: "Not used yet", tone: "neutral" } as const;
}

function ToolRow({ tool, isFirst }: { tool: Tool; isFirst: boolean }) {
  const { apiPath } = useOrganization();
  const client = useQueryClient();
  const queryKey = useResearchToolsKey();
  const toast = useToast();
  const signIn = useSignIn();
  const refresh = () => client.invalidateQueries({ queryKey });
  const path = apiPath(`/research-tools/${tool.id}`);
  const trial = useMutation<z.infer<typeof trialSchema>, ApiError>({
    mutationFn: () => api.post(`${path}/try`, trialSchema),
    onSettled: refresh,
  });
  const putFirst = useMutation<z.infer<typeof listSchema>, ApiError>({
    mutationFn: () => api.post(`${path}/first`, listSchema),
    onSuccess: (list) => {
      client.setQueryData(queryKey, list);
      toast({ tone: "success", title: `${tool.name} is now asked first` });
    },
  });
  const { label, tone } = stateOf(tool);
  const problem = signIn.error ?? trial.error ?? putFirst.error;
  return (
    <li className="flex flex-col gap-2 py-4 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium wrap-anywhere">{tool.name}</h3>
        <Badge tone={tone}>{label}</Badge>
      </div>
      <p className="text-muted wrap-anywhere">{tool.address}</p>
      {tool.problem && !problem && <p className="max-w-prose">{tool.problem}</p>}
      {tool.last_worked_at && (
        <p className="text-small text-muted">Last worked: {formatMoment(tool.last_worked_at)}</p>
      )}
      <div className="flex flex-wrap gap-2">
        {tool.needs_sign_in ? (
          <Button size="sm" loading={signIn.isPending} onClick={() => signIn.mutate(tool.id)}>
            Sign in
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            loading={trial.isPending}
            onClick={() => trial.mutate()}
          >
            Try it
          </Button>
        )}
        {!isFirst && (
          <Button
            variant="secondary"
            size="sm"
            loading={putFirst.isPending}
            onClick={() => putFirst.mutate()}
          >
            Ask first
          </Button>
        )}
        <RemoveTool tool={tool} />
      </div>
      <div role="status">
        {trial.data &&
          (trial.data.found === 0 ? (
            <p>It answered, but found no threads for a trial search.</p>
          ) : (
            <>
              <p>It works. A trial search found {trial.data.found} threads, such as:</p>
              <ul className="list-disc pl-5 text-muted">
                {trial.data.titles.map((title, index) => (
                  <li key={index} className="wrap-anywhere">
                    {title}
                  </li>
                ))}
              </ul>
            </>
          ))}
      </div>
      {problem && <Notice tone="danger">{describeError(problem)}</Notice>}
    </li>
  );
}

function RemoveTool({ tool }: { tool: Tool }) {
  const { apiPath } = useOrganization();
  const client = useQueryClient();
  const queryKey = useResearchToolsKey();
  const toast = useToast();
  const [isOpen, setIsOpen] = useState(false);
  const remove = useMutation<undefined, ApiError>({
    mutationFn: () => api.delete(apiPath(`/research-tools/${tool.id}`), z.undefined()),
    onSuccess: () => {
      setIsOpen(false);
      toast({ tone: "success", title: "Research tool removed" });
      return client.invalidateQueries({ queryKey });
    },
  });
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);
        remove.reset();
      }}
      trigger={
        <Button variant="ghost" size="sm">
          Remove
        </Button>
      }
      title={`Remove ${tool.name}?`}
      description="Scans stop using it, and its key or sign-in is deleted here. The threads it found stay."
      actions={
        <>
          <DialogClose>
            <Button variant="secondary">Keep it</Button>
          </DialogClose>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
            Remove
          </Button>
        </>
      }
    >
      {remove.error && <Notice tone="danger">{describeError(remove.error)}</Notice>}
    </Dialog>
  );
}

const newTool = z.object({
  name: z.string().trim().min(1, "Give it a name.").max(80, "Use at most 80 characters."),
  address: z.string().trim().startsWith("https://", "The address must start with https://."),
  access_key: z.string(),
});

function AddTool() {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Dialog
      open={isOpen}
      onOpenChange={setIsOpen}
      trigger={
        <Button variant="secondary" size="sm" className="self-start">
          Add another tool
        </Button>
      }
      title="Add a research tool"
      description="Any tool that searches Reddit or the web and has an MCP address. Its maker’s instructions name it. We check it before saving."
    >
      <AddToolForm onAdded={() => setIsOpen(false)} />
    </Dialog>
  );
}

function AddToolForm({ onAdded }: { onAdded: () => void }) {
  const { apiPath } = useOrganization();
  const client = useQueryClient();
  const queryKey = useResearchToolsKey();
  const toast = useToast();
  const { register, submit, problem, formState } = useApiForm(newTool, {
    defaultValues: { name: "", address: "", access_key: "" },
  });
  return (
    <form
      noValidate
      aria-label="Research tool"
      className="flex flex-col gap-4"
      onSubmit={submit(async (values) => {
        const tool = await api.post(apiPath("/research-tools"), toolSchema, values);
        toast({
          tone: "success",
          title: "Research tool added",
          description: tool.needs_sign_in ? "Sign in to it before scans can use it." : undefined,
        });
        await client.invalidateQueries({ queryKey });
        onAdded();
      })}
    >
      <FormProblem error={problem} />
      <FormField label="Name" error={formState.errors.name?.message}>
        <Input {...register("name")} />
      </FormField>
      <FormField label="MCP address" error={formState.errors.address?.message}>
        <Input inputMode="url" placeholder="https://" {...register("address")} />
      </FormField>
      <FormField label="Access key" optional error={formState.errors.access_key?.message}>
        <Input type="password" autoComplete="off" {...register("access_key")} />
      </FormField>
      <div>
        <Button type="submit" loading={formState.isSubmitting}>
          Check and add
        </Button>
      </div>
    </form>
  );
}
