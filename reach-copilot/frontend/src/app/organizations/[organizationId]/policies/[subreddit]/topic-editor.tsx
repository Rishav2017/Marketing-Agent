"use client";

import { CircleAlert, Trash2 } from "lucide-react";
import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  MAX_TEXT_LENGTH,
  type Minimum,
  type Policy,
  type Reason,
  type Statement,
  type Topic,
} from "../policy-api";
import { CHOICES, MINIMUMS, TOPIC_LABELS, type ChoiceTopic, type MinimumTopic } from "../wording";
import { Reasons } from "./policy-details";
import type { TopicProblem } from "./tidy";

export function topicElementId(topic: Topic) {
  return `topic-${topic}`;
}

interface TopicEditorProps {
  topic: Topic;
  policy: Policy;
  onChange: (change: Partial<Policy>) => void;
  note: string;
  onNoteChange: (note: string) => void;
  /** Whether it differs from what was suggested. */
  isChanged: boolean;
  reasons: readonly Reason[];
  problems: readonly TopicProblem[];
}

export function TopicEditor({
  topic,
  policy,
  onChange,
  note,
  onNoteChange,
  isChanged,
  reasons,
  problems,
}: TopicEditorProps) {
  const problemId = useId();
  return (
    <fieldset
      id={topicElementId(topic)}
      tabIndex={-1}
      aria-describedby={problems.length > 0 ? problemId : undefined}
      className="flex min-w-0 scroll-mt-5 flex-col gap-3 border-t border-line pt-4 outline-none"
    >
      <legend className="float-left font-semibold">{TOPIC_LABELS[topic]}</legend>
      <div className="flex flex-col gap-1 empty:hidden">
        <Reasons reasons={reasons} />
      </div>
      <Fields topic={topic} policy={policy} onChange={onChange} />
      {(isChanged || note !== "" || problems.length > 0) && (
        <FormField
          label="Reason"
          hint="Needed when this allows more than was suggested. It is kept in the history."
          optional
        >
          <Textarea
            rows={2}
            maxLength={MAX_TEXT_LENGTH}
            value={note}
            onChange={(event) => onNoteChange(event.target.value)}
          />
        </FormField>
      )}
      {problems.length > 0 && (
        <div id={problemId} className="flex flex-col gap-1 text-small text-danger-ink">
          {problems.map(({ message }, index) => (
            <p key={index} className="flex gap-1">
              <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {message}
            </p>
          ))}
        </div>
      )}
    </fieldset>
  );
}

type FieldsProps = Pick<TopicEditorProps, "topic" | "policy" | "onChange">;

function Fields({ topic, policy, onChange }: FieldsProps) {
  switch (topic) {
    case "outcome":
    case "ai_content":
    case "disclosure":
    case "links":
    case "strictness":
      return <ChoiceFields topic={topic} policy={policy} onChange={onChange} />;
    case "min_account_age_days":
    case "min_karma":
      return (
        <MinimumFields
          topic={topic}
          minimum={policy[topic]}
          onChange={(minimum) => onChange({ [topic]: minimum })}
        />
      );
    case "promotional_thread":
      return (
        <StatementFields
          textLabel="Name of the thread"
          addLabel="Add the thread"
          max={1}
          statements={policy.promotional_thread ? [policy.promotional_thread] : []}
          onChange={([thread]) => onChange({ promotional_thread: thread ?? null })}
        />
      );
    default:
      return (
        <StatementFields
          textLabel="In plain words"
          addLabel="Add one"
          statements={policy[topic]}
          onChange={(statements) => onChange({ [topic]: statements })}
        />
      );
  }
}

function ChoiceFields({ topic, policy, onChange }: FieldsProps & { topic: ChoiceTopic }) {
  const { value, quotes } = policy[topic];
  const options = Object.entries(CHOICES[topic]).map(([name, { label }]) => ({
    value: name,
    label,
  }));
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <FormField label="Conclusion">
        <Select
          options={options}
          value={value}
          onValueChange={(next) => onChange({ [topic]: { value: next, quotes } })}
        />
      </FormField>
      <QuoteFields
        quotes={quotes}
        onChange={(next) => onChange({ [topic]: { value, quotes: next } })}
      />
    </div>
  );
}

const minimumOptions = (["not_stated", "stated", "unclear"] as const).map((value) => ({
  value,
  label: MINIMUMS[value].label,
}));

interface MinimumFieldsProps {
  topic: MinimumTopic;
  minimum: Minimum;
  onChange: (minimum: Minimum) => void;
}

function MinimumFields({ topic, minimum, onChange }: MinimumFieldsProps) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="flex flex-col gap-3">
        <FormField label="Conclusion">
          <Select
            options={minimumOptions}
            value={minimum.status}
            onValueChange={(status) =>
              onChange({ ...minimum, status, value: status === "stated" ? minimum.value : null })
            }
          />
        </FormField>
        {minimum.status === "stated" && (
          <FormField label={topic === "min_karma" ? "Karma" : "Days"}>
            <Input
              inputMode="numeric"
              maxLength={9}
              value={minimum.value === null ? "" : String(minimum.value)}
              onChange={(event) => {
                const digits = event.target.value.replace(/\D/g, "");
                onChange({ ...minimum, value: digits ? Number(digits) : null });
              }}
            />
          </FormField>
        )}
      </div>
      <QuoteFields
        quotes={minimum.quotes}
        onChange={(quotes) => onChange({ ...minimum, quotes })}
      />
    </div>
  );
}

interface QuoteFieldsProps {
  quotes: readonly string[];
  onChange: (quotes: string[]) => void;
}

function QuoteFields({ quotes, onChange }: QuoteFieldsProps) {
  const addButton = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex min-w-0 flex-col items-start gap-3">
      {quotes.length === 0 && <p className="text-small text-muted">No rule text supports this yet.</p>}
      {quotes.map((quote, index) => {
        const label = quotes.length > 1 ? `Rule text ${index + 1}` : "Rule text";
        return (
          <div key={index} className="flex w-full items-end gap-1">
            <div className="min-w-0 flex-1">
              <FormField label={label}>
                <Textarea
                  rows={3}
                  value={quote}
                  onChange={(event) => onChange(quotes.with(index, event.target.value))}
                />
              </FormField>
            </div>
            <IconButton
              label={`Remove ${label.toLowerCase()}`}
              icon={<Trash2 aria-hidden />}
              onClick={() => {
                onChange(quotes.filter((_, other) => other !== index));
                addButton.current?.focus();
              }}
            />
          </div>
        );
      })}
      <Button
        ref={addButton}
        variant="secondary"
        size="sm"
        onClick={() => onChange([...quotes, ""])}
      >
        Add rule text
      </Button>
    </div>
  );
}

interface StatementFieldsProps {
  textLabel: string;
  addLabel: string;
  max?: number;
  statements: readonly Statement[];
  onChange: (statements: Statement[]) => void;
}

function StatementFields({
  textLabel,
  addLabel,
  max = Infinity,
  statements,
  onChange,
}: StatementFieldsProps) {
  const addButton = useRef<HTMLButtonElement>(null);
  const isFull = statements.length >= max;
  return (
    <div className="flex flex-col items-start gap-4">
      {statements.length === 0 && <p className="text-small text-muted">None recorded</p>}
      {statements.map((statement, index) => {
        const number = statements.length > 1 ? ` ${index + 1}` : "";
        const change = (part: Partial<Statement>) =>
          onChange(statements.with(index, { ...statement, ...part }));
        return (
          <div key={index} className="flex w-full items-end gap-1">
            <div className="grid min-w-0 flex-1 gap-4 sm:grid-cols-2">
              <FormField label={`${textLabel}${number}`}>
                <Textarea
                  rows={3}
                  maxLength={MAX_TEXT_LENGTH}
                  value={statement.text}
                  onChange={(event) => change({ text: event.target.value })}
                />
              </FormField>
              <FormField label={`Rule text${number}`}>
                <Textarea
                  rows={3}
                  value={statement.quote}
                  onChange={(event) => change({ quote: event.target.value })}
                />
              </FormField>
            </div>
            <IconButton
              label={`Remove${number || " it"}`}
              icon={<Trash2 aria-hidden />}
              onClick={() => {
                onChange(statements.filter((_, other) => other !== index));
                // The button may only appear once the row is gone.
                requestAnimationFrame(() => addButton.current?.focus());
              }}
            />
          </div>
        );
      })}
      {!isFull && (
        <Button
          ref={addButton}
          variant="secondary"
          size="sm"
          onClick={() => onChange([...statements, { text: "", quote: "" }])}
        >
          {addLabel}
        </Button>
      )}
    </div>
  );
}
