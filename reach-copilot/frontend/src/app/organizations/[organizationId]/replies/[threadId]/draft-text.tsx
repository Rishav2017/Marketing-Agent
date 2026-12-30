import type { Passage, Revision } from "../reply-api";
import { PassageDetails } from "./passage-details";

type Source = Revision["sources"][number];

interface Part {
  text: string;
  /** The numbers of the passages that this sentence rests on, counted from 1. */
  numbers: number[];
}

/** Splits a reply into the sentences that have sources and what stands between them. */
export function splitBySource(text: string, sources: Source[]) {
  const places = sources
    .map((source) => ({ ...source, start: text.indexOf(source.sentence) }))
    .filter(({ start, sentence }) => start >= 0 && sentence)
    .sort((one, other) => one.start - other.start);
  const passages: string[] = [];
  const parts: Part[] = [];
  let end = 0;
  for (const { sentence, start, passages: ids } of places) {
    if (start < end) continue;
    if (start > end) parts.push({ text: text.slice(end, start), numbers: [] });
    for (const id of ids) if (!passages.includes(id)) passages.push(id);
    parts.push({ text: sentence, numbers: ids.map((id) => passages.indexOf(id) + 1) });
    end = start + sentence.length;
  }
  if (end < text.length) parts.push({ text: text.slice(end), numbers: [] });
  return { parts, passages };
}

interface DraftTextProps {
  text: string;
  sources: Source[];
  passages: Passage[];
}

/** The reply as plain text, with a number after each sentence that rests on the knowledge base. */
export function DraftText({ text, sources, passages: known }: DraftTextProps) {
  const { parts, passages } = splitBySource(text, sources);
  return (
    <>
      <div className="wrap-anywhere whitespace-pre-wrap">
        {parts.map(({ text: words, numbers }, index) =>
          numbers.length === 0 ? (
            words
          ) : (
            <span key={index}>
              <span className="underline decoration-muted decoration-dotted underline-offset-4">
                {words}
              </span>
              {/* Not selectable, so that it is never copied into the reply. */}
              <sup className="text-caption font-medium text-accent-ink select-none">
                <span className="sr-only"> Source </span>
                {numbers.join(", ")}
              </sup>
            </span>
          ),
        )}
      </div>
      {passages.length > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className="font-medium">What the numbered sentences rest on</h4>
          <ol className="flex flex-col gap-2">
            {passages.map((id, index) => (
              <li key={id} className="grid grid-cols-[auto_1fr] gap-x-2">
                <span className="text-small font-medium text-accent-ink">{index + 1}</span>
                <PassageDetails passage={known.find((passage) => passage.id === id)} />
              </li>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}
