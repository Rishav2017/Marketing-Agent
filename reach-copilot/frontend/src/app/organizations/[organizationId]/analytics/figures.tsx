import { LABELS } from "@/components/results/wording";
import { Badge } from "@/components/ui/badge";
import { linkClass } from "@/components/ui/link-class";
import {
  countsOf,
  figureOf,
  formatValue,
  type Definition,
  type Definitions,
  type Figure,
  type FigureName,
} from "./analytics-api";

const SECTIONS: { title: string; hint?: string; names: FigureName[] }[] = [
  {
    title: "Finding and approving",
    names: [
      "discovery_volume",
      "high_intent_opportunities",
      "opportunity_conversion",
      "approval_rate",
      "publishing_rate",
    ],
  },
  {
    title: "Published replies",
    names: ["replies_published", "replies_live", "replies_removed", "reply_survival", "upvotes"],
  },
  {
    title: "Visits and leads",
    hint: "Do not add up numbers with different labels: they can count the same people twice.",
    names: [
      "visits_measured",
      "visits_attributed",
      "visits_estimated",
      "leads_measured",
      "leads_attributed",
      "conversion_rate",
      "other_leads_measured",
      "other_leads_estimated",
    ],
  },
];

export function Figures({
  definitions,
  figures,
}: {
  definitions: Definitions;
  figures: readonly Figure[];
}) {
  return SECTIONS.map(({ title, hint, names }) => (
    <section key={title} aria-label={title} className="flex flex-col gap-3">
      <div>
        <h2 className="text-heading font-semibold">{title}</h2>
        {hint && <p className="text-small text-muted">{hint}</p>}
      </div>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {names.map((name) => (
          <FigureCard key={name} definition={definitions[name]} figure={figureOf(figures, name)} />
        ))}
      </ul>
    </section>
  ));
}

function FigureCard({ definition, figure }: { definition: Definition; figure: Figure }) {
  const { value, reason, note } = figure;
  const counts = countsOf(figure);
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-card border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{definition.title}</h3>
        <Badge tone={LABELS[definition.label].tone}>{LABELS[definition.label].name}</Badge>
      </div>
      {value === null ? (
        <p className="text-muted">
          <span className="font-semibold text-ink">No data.</span> {reason}
        </p>
      ) : (
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-title font-semibold tabular-nums">
            {formatValue(value, definition.kind)}
          </span>
          {counts && <span className="text-muted">{counts}</span>}
        </p>
      )}
      {note && <p className="text-small text-muted">{note}</p>}
      <details className="mt-auto text-small">
        <summary className={`${linkClass} w-fit cursor-pointer`}>
          What this means<span className="sr-only">: {definition.title}</span>
        </summary>
        <Meaning definition={definition} />
      </details>
    </li>
  );
}

const BASIS: Record<Definition["basis"], string> = {
  our_records: "What was done and found in this app.",
  told_by_people: "Numbers your team told us. We did not measure them ourselves.",
};

function Meaning({ definition }: { definition: Definition }) {
  const lines = [
    ["Counts", definition.counts],
    ["Out of", definition.out_of],
    ["Date that counts", definition.date],
    ["Comes from", BASIS[definition.basis]],
    ["Good to know", definition.note],
  ];
  return (
    <dl className="mt-2 flex flex-col gap-2 text-small">
      {lines.map(
        ([term, text]) =>
          text && (
            <div key={term}>
              <dt className="font-medium">{term}</dt>
              <dd className="text-muted">{text}</dd>
            </div>
          ),
      )}
    </dl>
  );
}
