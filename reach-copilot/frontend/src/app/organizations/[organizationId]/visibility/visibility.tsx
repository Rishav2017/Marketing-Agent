"use client";

import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { Tabs } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import { Answers } from "./answers";
import { CheckProgress } from "./check-progress";
import {
  engineLook,
  explain,
  latestWeek,
  plural,
  progressOf,
  requestId,
  runSchema,
  useEngines,
  useQuestions,
  useRefresh,
  type AnswerFilter,
  type EngineNumbers,
} from "./data";
import { EngineCard } from "./engine-card";
import { Questions } from "./questions";
import { Sources } from "./sources";
import { Trend } from "./trend";
import { weekLabel } from "./weeks";

const ranges = [
  { value: "4", label: "Last 4 checks" },
  { value: "12", label: "Last 12 checks" },
  { value: "26", label: "Last 26 checks" },
  { value: "53", label: "Last 53 checks" },
] as const;
type Range = (typeof ranges)[number]["value"];

export function Visibility() {
  const { can, apiPath } = useOrganization();
  const refresh = useRefresh();
  const toast = useToast();
  const [tab, setTab] = useState("results");
  const [range, setRange] = useState<Range>("12");
  const engines = useEngines(Number(range));
  const questions = useQuestions();
  const mayManage = can("manage_discovery");

  const progress = progressOf(engines.data ?? [], latestWeek(engines.data ?? []));
  const isRunning = progress.pending > 0;

  // Says so when a check ends while this page is open.
  const wasRunning = useRef(false);
  const { answered, failed } = progress;
  const { dataUpdatedAt } = engines;
  useEffect(() => {
    if (isRunning) {
      wasRunning.current = true;
    } else if (wasRunning.current) {
      wasRunning.current = false;
      toast({
        tone: failed > 0 ? "neutral" : "success",
        title: "The check is finished",
        description: `${plural(answered, "answer")}${failed > 0 ? `, ${failed} failed. Check now asks the failed ones again.` : "."}`,
      });
    }
  }, [isRunning, dataUpdatedAt, answered, failed, toast]);

  const check = useMutation({
    mutationFn: () => api.post(apiPath("/visibility/runs"), runSchema),
    onSuccess: async ({ pending }) => {
      setTab("results");
      if (pending === 0) {
        toast({
          title: "Everything was already asked this week",
          description: "New questions and failed answers are asked when you check again.",
        });
      } else {
        wasRunning.current = true;
      }
      await refresh("engines");
    },
  });

  return (
    <>
      <PageHeader
        title="AI visibility"
        description="Whether AI assistants name your brand when buyers ask them for advice."
        actions={
          mayManage && (
            <Button
              loading={check.isPending}
              disabled={isRunning || questions.data?.total === 0}
              onClick={() => check.mutate()}
            >
              {isRunning ? "Checking" : "Check now"}
            </Button>
          )
        }
      />
      <div className="flex flex-col gap-6">
        {check.error && (
          <Notice tone="danger">
            <p className="font-medium">The check did not start</p>
            <p>{explain(check.error)}</p>
          </Notice>
        )}
        {isRunning && (
          <CheckProgress
            {...progress}
            onRestart={mayManage ? () => check.mutate() : undefined}
            restarting={check.isPending}
          />
        )}
        <Tabs
          label="AI visibility"
          value={tab}
          onValueChange={setTab}
          tabs={[
            {
              value: "results",
              label: "Results",
              content: engines.data ? (
                engines.data.length > 0 ? (
                  <Results
                    engines={engines.data}
                    range={range}
                    onRangeChange={setRange}
                    isStale={engines.isPlaceholderData}
                  />
                ) : (
                  <NothingYet
                    mayManage={mayManage}
                    hasQuestions={Boolean(questions.data?.total)}
                    onAddQuestions={() => setTab("questions")}
                  />
                )
              ) : engines.error ? (
                <ErrorState
                  title="The results could not be loaded"
                  description={explain(engines.error)}
                  requestId={requestId(engines.error)}
                  onRetry={() => void engines.refetch()}
                  retrying={engines.isFetching}
                />
              ) : (
                <Loading label="Loading results">
                  <div className="grid gap-4 lg:grid-cols-3">
                    {[1, 2, 3].map((card) => (
                      <Skeleton key={card} className="h-72 w-full" />
                    ))}
                  </div>
                </Loading>
              ),
            },
            {
              value: "questions",
              label: questions.data ? `Questions (${questions.data.total})` : "Questions",
              content: <Questions />,
            },
          ]}
        />
      </div>
    </>
  );
}

function NothingYet({
  mayManage,
  hasQuestions,
  onAddQuestions,
}: {
  mayManage: boolean;
  hasQuestions: boolean;
  onAddQuestions: () => void;
}) {
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <EmptyState
          title="Nothing has been checked yet"
          titleAs="h2"
          description={
            !mayManage
              ? "Results appear here after the first weekly check."
              : hasQuestions
                ? "Your questions are asked once a week. Choose Check now to start the first check."
                : "Start by adding questions that a buyer would ask an AI assistant."
          }
          action={
            mayManage &&
            !hasQuestions && <Button onClick={onAddQuestions}>Add questions</Button>
          }
        />
      </Card>
      <Method />
    </div>
  );
}

function Method() {
  return (
    <Card title="How this is measured">
      <ul className="flex max-w-prose list-disc flex-col gap-2 pl-5 text-muted">
        <li>
          Once a week, each engine gets each of your active questions once, through its official
          service for developers. Its app may answer differently.
        </li>
        <li>
          <strong className="font-semibold text-ink">Each check is one sample.</strong> The same
          engine can answer the same question differently a minute later, so do not read much into
          one week or a few answers. Look for changes that last.
        </li>
        <li>
          An answer counts as a mention when your brand name appears in its text. This does not say
          whether it recommends you, so read the answers too.
        </li>
        <li>
          Questions that failed or are still waiting are shown, but never counted. &ldquo;No
          data&rdquo; means there was nothing to measure. It does not mean 0%.
        </li>
        <li>Engines differ, so their numbers are not added up into one.</li>
      </ul>
    </Card>
  );
}

type View = "absent" | "answers" | "sources";
interface Detail {
  engine: string;
  view: View;
  filter: AnswerFilter;
}

function Results({
  engines,
  range,
  onRangeChange,
  isStale,
}: {
  engines: readonly EngineNumbers[];
  range: Range;
  onRangeChange: (range: Range) => void;
  isStale: boolean;
}) {
  const weeks = [...new Set(engines.flatMap((engine) => engine.weeks.map(({ week }) => week)))]
    .sort()
    .reverse();
  const [chosenWeek, setChosenWeek] = useState<string | null>(null);
  const week = chosenWeek && weeks.includes(chosenWeek) ? chosenWeek : weeks[0];
  const [detail, setDetail] = useState<Detail>({
    engine: engines[0].engine,
    view: "absent",
    filter: "all",
  });
  const details = useRef<HTMLDivElement>(null);

  function showAnswers(engine: string, filter: AnswerFilter) {
    setDetail(
      filter === "absent"
        ? { engine, view: "absent", filter: "all" }
        : { engine, view: "answers", filter },
    );
    details.current?.focus({ preventScroll: true });
    details.current?.scrollIntoView?.({ block: "start" });
  }

  return (
    <div className="flex flex-col gap-6" aria-busy={isStale}>
      <div className="flex flex-wrap gap-4">
        <div className="w-56">
          <FormField label="Week">
            <Select
              options={weeks.map((value) => ({ value, label: weekLabel(value) }))}
              value={week}
              onValueChange={setChosenWeek}
            />
          </FormField>
        </div>
        <div className="w-44">
          <FormField label="History">
            <Select options={ranges} value={range} onValueChange={onRangeChange} />
          </FormField>
        </div>
      </div>

      <section aria-labelledby="engines-title" className="flex flex-col gap-3">
        <div>
          <h2 id="engines-title" className="text-heading font-semibold">
            Engines side by side
          </h2>
          <p className="text-muted">
            {weekLabel(week)}. Measured from stored answers, one sample for each question.
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {engines.map((engine) => (
            <EngineCard key={engine.engine} engine={engine} week={week} onShowAnswers={showAnswers} />
          ))}
        </div>
      </section>

      <Trend engines={engines} />

      <div
        ref={details}
        tabIndex={-1}
        role="region"
        aria-label="Behind the numbers"
        className="scroll-mt-6 rounded-card outline-none"
      >
        <Details engines={engines} week={week} detail={detail} onChange={setDetail} />
      </div>
      <Method />
    </div>
  );
}

const filters = [
  { value: "all", label: "Everything asked" },
  { value: "answered", label: "Answered" },
  { value: "mentioned", label: "Mentioned" },
  { value: "absent", label: "Not mentioned" },
  { value: "failed", label: "Failed" },
  { value: "pending", label: "Waiting" },
] as const;

function Details({
  engines,
  week,
  detail,
  onChange,
}: {
  engines: readonly EngineNumbers[];
  week: string;
  detail: Detail;
  onChange: (detail: Detail) => void;
}) {
  const engine = engines.find((item) => item.engine === detail.engine) ?? engines[0];
  const { name } = engineLook(engine.engine);
  const numbers = engine.weeks.find((item) => item.week === week);
  const slice = {
    engine: engine.engine,
    week,
    version: numbers ? `${numbers.answered} ${numbers.failed} ${numbers.pending}` : "",
  };
  const place = `${engine.engine} ${week}`;

  return (
    <Card
      title="Behind the numbers"
      description={`What ${name} said in the ${weekLabel(week).replace("Week", "week")}.`}
      actions={
        <div className="w-44">
          <Select
            aria-label="Engine"
            options={engines.map((item) => ({
              value: item.engine,
              label: engineLook(item.engine).name,
            }))}
            value={engine.engine}
            onValueChange={(value) => onChange({ ...detail, engine: value })}
          />
        </div>
      }
    >
      {numbers ? (
        <Tabs
          label="Behind the numbers"
          value={detail.view}
          onValueChange={(view) => onChange({ ...detail, view: view as View })}
          tabs={[
            {
              value: "absent",
              label: `Where you are absent (${numbers.answered - numbers.brand_mentions})`,
              content:
                numbers.answered === 0 ? (
                  <EmptyState
                    title="No data"
                    description="There are no answers in this week, so nobody can say where you are absent."
                  />
                ) : (
                  <Answers key={place} slice={slice} filter="absent" />
                ),
            },
            {
              value: "answers",
              label: `All answers (${numbers.questions})`,
              content: (
                <div className="flex flex-col gap-4">
                  <div className="w-52">
                    <Select
                      aria-label="Show"
                      options={filters}
                      value={detail.filter}
                      onValueChange={(filter) => onChange({ ...detail, filter })}
                    />
                  </div>
                  <Answers key={`${place} ${detail.filter}`} slice={slice} filter={detail.filter} />
                </div>
              ),
            },
            {
              value: "sources",
              label: "Cited sources",
              content: (
                <Sources key={place} slice={slice} firstWeek={engine.weeks[0].week === week} />
              ),
            },
          ]}
        />
      ) : (
        <p className="text-muted">{name} was not asked in this week.</p>
      )}
    </Card>
  );
}
