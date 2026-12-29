import type { ReactNode } from "react";
import { linkClass } from "@/components/ui/link-class";
import type { Answer } from "./data";
import { isWebAddress } from "./source-link";

/**
 * The answer as plain text, never as markup, because it comes from outside. The places that cite
 * a source are links, which OpenAI requires. Marks that do not fit the text are left out.
 */
export function AnswerText({ answer }: { answer: Answer }) {
  // The backend counts whole characters. JavaScript counts an emoji as two.
  const characters = Array.from(answer.answer ?? "");
  const parts: ReactNode[] = [];
  let shown = 0;
  const marks = [...answer.citation_marks].sort((a, b) => a.start - b.start || a.end - b.end);
  for (const { source: place, start, end } of marks) {
    const source = answer.sources[place - 1];
    if (!source || !isWebAddress(source.url)) continue;
    if (start < shown || end <= start || end > characters.length) continue;
    const words = characters.slice(start, end).join("");
    if (!words.trim()) continue;
    parts.push(
      characters.slice(shown, start).join(""),
      <a
        key={start}
        href={source.url}
        title={source.url}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className={linkClass}
      >
        {words}
        <span className="sr-only">{` (source ${place}, ${source.domain}, opens in a new tab)`}</span>
      </a>,
    );
    shown = end;
  }
  parts.push(characters.slice(shown).join(""));
  return <p className="max-w-prose whitespace-pre-wrap wrap-anywhere">{parts}</p>;
}
