"use client";

import { useMutation } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { Pager } from "@/components/pager";
import {
  importedSchema,
  importPreviewSchema,
  useResultsAddress,
  type ImportPreview,
} from "@/components/results/results-api";
import { formatAmount, formatDay, EVIDENCE, LABELS, METRICS } from "@/components/results/wording";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { linkClass } from "@/components/ui/link-class";
import { Notice } from "@/components/ui/notice";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";

const MAX_BYTES = 1_000_000;
const ROWS = 10;

const countLines = (count: number) => `${formatAmount(count)} ${count === 1 ? "line" : "lines"}`;

export function ImportFile() {
  const { path, refresh } = useResultsAddress();
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string>();
  const check = useMutation<{ file: Blob; preview: ImportPreview }, ApiError, Blob>({
    mutationFn: async (file) => ({
      file,
      preview: await api.post(`${path}/import/preview`, importPreviewSchema, file),
    }),
    onError: (error) => setProblem(describeError(error)),
  });
  const add = useMutation({
    mutationFn: ({ file, preview }: { file: Blob; preview: ImportPreview }) =>
      api.post(`${path}/import`, importedSchema, file, { query: { preview: preview.preview } }),
    onSuccess: () => {
      check.reset();
      if (input.current) input.current.value = "";
      return refresh();
    },
  });

  function startAgain() {
    setProblem(undefined);
    check.reset();
    add.reset();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (check.isPending) return;
    startAgain();
    const file = input.current?.files?.[0];
    if (!file) return setProblem("Choose a file.");
    if (file.size > MAX_BYTES) return setProblem("This file is larger than 1 MB. Split it.");
    // A copy, so that what is added is what was checked even if the file changes meanwhile.
    check.mutate(new Blob([await file.arrayBuffer()]));
  }

  return (
    <Card
      title="Import a CSV file"
      description="You see what would be added before anything is saved. Importing a file again adds nothing twice."
    >
      <FileFormat templateHref={`/api/v1${path}/import/template`} />
      <form
        noValidate
        aria-label="Import a CSV file"
        onSubmit={(event) => void submit(event)}
        className="flex flex-col items-start gap-4"
      >
        <div className="w-full max-w-form">
          <FormField label="CSV file" hint="At most 1 MB and 2,000 lines." error={problem}>
            <Input
              ref={input}
              type="file"
              accept=".csv,.tsv,.txt,text/csv"
              className="py-1.5"
              onChange={startAgain}
            />
          </FormField>
        </div>
        <Button type="submit" variant="secondary" loading={check.isPending}>
          Check the file
        </Button>
      </form>
      {check.data && (
        <Preview
          // Starts on the first page for each file.
          key={check.submittedAt}
          preview={check.data.preview}
          adding={add.isPending}
          onAdd={() => add.mutate(check.data)}
        />
      )}
      {add.error && <Notice tone="danger">{describeError(add.error as ApiError)}</Notice>}
      {add.data && (
        <Notice tone="success">
          Added {countLines(add.data.added)}.
          {add.data.left_out > 0 && ` Left out ${countLines(add.data.left_out)} with a problem.`}
        </Notice>
      )}
    </Card>
  );
}

function FileFormat({ templateHref }: { templateHref: string }) {
  return (
    <div className="flex flex-col gap-3">
      <p>
        <a href={templateHref} download className={linkClass}>
          Download the template
        </a>{" "}
        and replace its example lines.
      </p>
      <details>
        <summary className="focus-ring w-fit cursor-pointer rounded-small font-medium">
          What goes in each column
        </summary>
        <dl className="mt-3 flex flex-col gap-2 [&_dd]:text-muted [&_dt]:font-medium">
          <div>
            <dt>date</dt>
            <dd>The day, as 2026-12-31.</dd>
          </div>
          <div>
            <dt>type</dt>
            <dd>visits or leads.</dd>
          </div>
          <div>
            <dt>amount</dt>
            <dd>How many that day, as a whole number.</dd>
          </div>
          <div>
            <dt>reply</dt>
            <dd>
              The link of your comment, or the campaign tag of its link. Leave it empty for leads you
              cannot connect to a reply.
            </dd>
          </div>
          <div>
            <dt>evidence</dt>
            <dd>
              For visits: tagged link, referrer or estimate. For leads of a reply: tagged link or told us.
              For leads without a reply: own records or estimate.
            </dd>
          </div>
        </dl>
      </details>
      <p className="text-muted">
        Other columns, such as names or email addresses, are not read or saved. It is best to delete them
        before you upload.
      </p>
    </div>
  );
}

function Preview({
  preview,
  adding,
  onAdd,
}: {
  preview: ImportPreview;
  adding: boolean;
  onAdd: () => void;
}) {
  const { to_add: toAdd, problems, already_recorded: known, ignored_columns: ignored } = preview;
  const [page, setPage] = useState(1);
  const [problemPage, setProblemPage] = useState(1);
  const shown = <Item,>(items: Item[], at: number) => items.slice((at - 1) * ROWS, at * ROWS);
  return (
    <div className="flex flex-col gap-4 border-t border-line pt-4">
      <div role="status">
        <h3 className="font-semibold">
          {toAdd.length === 0 ? "Nothing new to add" : `${countLines(toAdd.length)} to add`}
        </h3>
        {known > 0 && <p>{countLines(known)} already recorded.</p>}
        {problems.length > 0 && <p>{countLines(problems.length)} with a problem, left out.</p>}
        {ignored.length > 0 && (
          <p className="wrap-anywhere text-muted">Columns not read: {ignored.join(", ")}.</p>
        )}
      </div>
      {problems.length > 0 && (
        <>
          <Table label="Lines with a problem">
            <TableHead>
              <TableRow>
                <TableHeader>Line</TableHeader>
                <TableHeader>What is wrong</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {shown(problems, problemPage).map(({ line, message }) => (
                <TableRow key={line}>
                  <TableCell>{line}</TableCell>
                  <TableCell>{message}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pager
            label="Pages of lines with a problem"
            page={problemPage}
            pageSize={ROWS}
            total={problems.length}
            onChange={setProblemPage}
          />
        </>
      )}
      {toAdd.length > 0 && (
        <>
          <Table label="Lines to add">
            <TableHead>
              <TableRow>
                <TableHeader>Line</TableHeader>
                <TableHeader>Day</TableHeader>
                <TableHeader>Number</TableHeader>
                <TableHeader>Reply in</TableHeader>
                <TableHeader>How you know</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {shown(toAdd, page).map((one) => (
                <TableRow key={one.line}>
                  <TableCell>{one.line}</TableCell>
                  <TableCell className="whitespace-nowrap">{formatDay(one.happened_on)}</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {formatAmount(one.amount)} {METRICS[one.metric].toLowerCase()}
                  </TableCell>
                  <TableCell>
                    <span className="block min-w-40 wrap-anywhere">
                      {one.published_reply_id
                        ? (one.thread_title ?? "Thread without a title")
                        : "Not credited to a reply"}
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="flex min-w-48 flex-col items-start gap-1">
                      <Badge tone={LABELS[one.label].tone}>{LABELS[one.label].name}</Badge>
                      {EVIDENCE[one.evidence]}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pager
            label="Pages of lines to add"
            page={page}
            pageSize={ROWS}
            total={toAdd.length}
            onChange={setPage}
          />
          <div>
            <Button loading={adding} onClick={onAdd}>
              Add {countLines(toAdd.length)}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
