import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import type { Reply } from "../reply-api";
import { PassageDetails } from "./passage-details";

/** What the AI found out. Its words are shown as plain text. */
export function ResearchPanel({ reply, children }: { reply: Reply; children: ReactNode }) {
  const { findings, passages } = reply;
  return (
    <Card
      title="Research"
      description={
        findings
          ? "Written by AI from the thread and your knowledge base. Check it before you rely on it."
          : "What the author needs, what a helpful answer covers, and what your knowledge base says about it."
      }
    >
      {children}
      {findings && (
        <div className="flex flex-col gap-4">
          <Part title="What the author asks">
            <p>{findings.question}</p>
            <Quote text={findings.question_quote} />
          </Part>
          {findings.pain_point && (
            <Part title="The main problem">
              <p>{findings.pain_point}</p>
              <Quote text={findings.pain_point_quote} />
            </Part>
          )}
          <Part title="What a helpful answer covers">
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {findings.points_to_cover.map((point, index) => (
                <li key={index}>{point}</li>
              ))}
            </ul>
          </Part>
          <Part title="Recommended approach">
            <p>{findings.recommended_approach}</p>
          </Part>
          <Part title="Facts from your knowledge base">
            {findings.relevant_facts.length === 0 ? (
              <p className="text-muted">None helps with this question.</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {findings.relevant_facts.map(({ passage_id: id, why }) => (
                  <li key={id} className="flex flex-col gap-1">
                    <span>{why}</span>
                    <PassageDetails passage={passages.find((passage) => passage.id === id)} />
                  </li>
                ))}
              </ul>
            )}
          </Part>
        </div>
      )}
    </Card>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1 wrap-anywhere">
      <h3 className="font-medium">{title}</h3>
      {children}
    </section>
  );
}

function Quote({ text }: { text: string | null }) {
  return text && <blockquote className="border-l-2 border-line pl-3 text-muted">{text}</blockquote>;
}
