"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, CircleCheck } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { Tabs } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, ApiError } from "@/lib/api/client";
import { asSentence, describeError } from "@/lib/api/describe-error";
import {
  addedPagesSchema,
  FILE_ENDINGS,
  MAX_FILE_MEGABYTES,
  MAX_NAME_LENGTH,
  MAX_PAGES_AT_ONCE,
  MAX_PASTED_CHARACTERS,
  sourceSchema,
  useSourcesAddress,
  type Category,
} from "./knowledge-api";
import { CATEGORIES } from "./wording";

export function AddSources() {
  return (
    <Card
      title="Add sources"
      description="Drafts take facts about your product only from here. Add only what may be said in public."
    >
      <Tabs
        label="Kind of source"
        tabs={[
          { value: "pages", label: "Website pages", content: <AddPages /> },
          { value: "files", label: "Files", content: <AddFiles /> },
          { value: "text", label: "Pasted text", content: <AddText /> },
        ]}
      />
    </Card>
  );
}

function useRefreshSources() {
  const queryClient = useQueryClient();
  const { queryKey } = useSourcesAddress();
  return () => queryClient.invalidateQueries({ queryKey: [...queryKey, "list"] });
}

function AddPages() {
  const { path } = useSourcesAddress();
  const refresh = useRefreshSources();
  const toast = useToast();
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string>();

  const add = useMutation({
    mutationFn: (urls: string[]) => api.post(`${path}/web-pages`, addedPagesSchema, { urls }),
    onSuccess: ({ added, already_present: known }) => {
      setTyped("");
      toast({
        tone: added.length > 0 ? "success" : "neutral",
        title:
          added.length === 0
            ? "Nothing new was added"
            : `${added.length} ${added.length === 1 ? "page" : "pages"} added`,
        description:
          known > 0 ? `Already in your knowledge base: ${known}.` : "We are reading them now.",
      });
      return refresh();
    },
    onError: (error: ApiError, urls) => {
      // The server names each refused address as "urls.0".
      const refused = error.fields.flatMap(({ field, message }) => {
        const url = urls[Number(field.split(".")[1])];
        return url === undefined ? [] : [`${url}: ${asSentence(message)}`];
      });
      setProblem(refused.join(" ") || describeError(error));
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (add.isPending) return;
    const urls = typed.split(/\s+/).filter(Boolean);
    const found =
      urls.length === 0
        ? "Enter at least one address."
        : urls.length > MAX_PAGES_AT_ONCE
          ? `Add at most ${MAX_PAGES_AT_ONCE} pages at a time.`
          : undefined;
    setProblem(found);
    if (!found) add.mutate(urls);
  }

  return (
    <form noValidate aria-label="Add website pages" onSubmit={submit} className="flex flex-col gap-4">
      <FormField
        label="Page addresses"
        hint={`One on each line, at most ${MAX_PAGES_AT_ONCE}. Only these pages are read, not the pages they link to.`}
        error={problem}
      >
        <Textarea
          rows={3}
          inputMode="url"
          autoCapitalize="none"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      </FormField>
      <div>
        <Button type="submit" loading={add.isPending}>
          Add pages
        </Button>
      </div>
    </form>
  );
}

interface FileResult {
  name: string;
  problem?: string;
}

/** Spares a long upload that the server would refuse. The server checks the content. */
function checkFile(file: File) {
  const name = file.name.toLowerCase();
  if (!FILE_ENDINGS.some((ending) => name.endsWith(ending))) {
    return "Upload a PDF, Word (.docx), HTML, Markdown or plain text file.";
  }
  if (file.size === 0) return "This file is empty.";
  if (file.size > MAX_FILE_MEGABYTES * 1024 * 1024) {
    return `This file is larger than ${MAX_FILE_MEGABYTES} MB. Split it into smaller files.`;
  }
  return undefined;
}

function AddFiles() {
  const { path } = useSourcesAddress();
  const refresh = useRefreshSources();
  const input = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState<Category>("product_docs");
  const [problem, setProblem] = useState<string>();
  const [results, setResults] = useState<FileResult[]>([]);
  const [uploading, setUploading] = useState<string>();

  async function upload(file: File): Promise<FileResult> {
    const refused = checkFile(file);
    if (refused) return { name: file.name, problem: refused };
    try {
      await api.post(`${path}/files`, sourceSchema, file, {
        query: { file_name: file.name, category },
      });
      return { name: file.name };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return { name: file.name, problem: describeError(error) };
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const files = [...(input.current?.files ?? [])];
    setProblem(files.length === 0 ? "Choose at least one file." : undefined);
    if (files.length === 0 || uploading) return;
    setResults([]);
    for (const [index, file] of files.entries()) {
      setUploading(`Uploading ${index + 1} of ${files.length}: ${file.name}`);
      const result = await upload(file);
      setResults((earlier) => [...earlier, result]);
      if (!result.problem) void refresh();
    }
    setUploading(undefined);
    if (input.current) input.current.value = "";
  }

  return (
    <form
      noValidate
      aria-label="Upload files"
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="Choose files"
          hint={`PDF, Word (.docx), HTML, Markdown or plain text, at most ${MAX_FILE_MEGABYTES} MB each.`}
          error={problem}
        >
          <Input
            ref={input}
            type="file"
            multiple
            accept={FILE_ENDINGS.join(",")}
            disabled={uploading !== undefined}
            className="py-1.5"
          />
        </FormField>
        <CategoryField value={category} onChange={setCategory} />
      </div>
      <div>
        <Button type="submit" loading={uploading !== undefined}>
          Upload
        </Button>
      </div>
      <div role="status" className="flex flex-col gap-1 empty:hidden">
        {uploading && <p className="wrap-anywhere text-muted">{uploading}</p>}
        {results.map(({ name, problem: refused }, index) => (
          <p
            key={index}
            className={`flex gap-2 ${refused ? "text-danger-ink" : "text-success-ink"}`}
          >
            {refused ? (
              <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            ) : (
              <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
            )}
            <span className="min-w-0 wrap-anywhere">
              {name}: {refused ?? "Uploaded. We are reading it now."}
            </span>
          </p>
        ))}
      </div>
    </form>
  );
}

function AddText() {
  const { path } = useSourcesAddress();
  const refresh = useRefreshSources();
  const toast = useToast();
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [category, setCategory] = useState<Category>("internal");
  const [problems, setProblems] = useState<{ name?: string; text?: string }>({});

  const add = useMutation<unknown, ApiError>({
    mutationFn: () => api.post(`${path}/text`, sourceSchema, { name, text, category }),
    onSuccess: () => {
      setName("");
      setText("");
      toast({ tone: "success", title: "Text added", description: "We are reading it now." });
      return refresh();
    },
    onError: ({ fields }) =>
      setProblems(
        Object.fromEntries(fields.map(({ field, message }) => [field, asSentence(message)])),
      ),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (add.isPending) return;
    const found = {
      name: name.trim() ? undefined : "Give the text a name.",
      text: !text.trim()
        ? "Paste some text."
        : text.length > MAX_PASTED_CHARACTERS
          ? `Use at most ${MAX_PASTED_CHARACTERS.toLocaleString("en")} characters, or upload it as a file.`
          : undefined,
    };
    setProblems(found);
    if (!found.name && !found.text) add.mutate();
  }

  return (
    <form noValidate aria-label="Add text" onSubmit={submit} className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Name" hint="For example, Refund policy." error={problems.name}>
          <Input
            maxLength={MAX_NAME_LENGTH}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>
        <CategoryField value={category} onChange={setCategory} />
      </div>
      <FormField
        label="Text"
        hint={`${text.length.toLocaleString("en")} of ${MAX_PASTED_CHARACTERS.toLocaleString("en")} characters`}
        error={problems.text}
      >
        <Textarea rows={8} value={text} onChange={(event) => setText(event.target.value)} />
      </FormField>
      {add.error && add.error.fields.length === 0 && (
        <Notice tone="danger">{describeError(add.error)}</Notice>
      )}
      <div>
        <Button type="submit" loading={add.isPending}>
          Add text
        </Button>
      </div>
    </form>
  );
}

const categoryOptions = (["product_docs", "faq", "internal"] as const).map((value) => ({
  value,
  label: CATEGORIES[value],
}));

interface CategoryFieldProps {
  value: Category;
  onChange: (value: Category) => void;
}

function CategoryField({ value, onChange }: CategoryFieldProps) {
  return (
    <FormField label="What it is">
      <Select<Category> options={categoryOptions} value={value} onValueChange={onChange} />
    </FormField>
  );
}
