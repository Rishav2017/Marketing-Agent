import { CircleCheck } from "lucide-react";
import type { ReactNode } from "react";

/** One add-on's page: a headline, then a single card with the price on the left and what it covers on the right. */
export function Offer({
  accent,
  rest,
  intro,
  plan,
  badge,
  price,
  per,
  action,
  notes,
  included,
  whyTitle,
  why,
}: {
  accent: string;
  rest: string;
  intro: string;
  plan: string;
  badge: string;
  price: string;
  per: string;
  action: ReactNode;
  notes: ReactNode[];
  included: string[];
  whyTitle: string;
  why: string;
}) {
  return (
    <div className="offer">
      <header className="offer-head">
        <h1>
          <span className="offer-accent">{accent}</span> {rest}
        </h1>
        <p>{intro}</p>
      </header>
      <section className="offer-card">
        <div className="offer-buy">
          <div className="offer-plan">
            <h2>{plan}</h2>
            <span className="offer-badge">{badge}</span>
          </div>
          <p className="offer-price">
            <strong>{price}</strong> <span>{per}</span>
          </p>
          {/* Design only for now: nothing is charged or sent yet. */}
          <button type="button" className="offer-cta">
            {action}
          </button>
          {notes.map((note, i) => (
            <p key={i} className="offer-note">
              {note}
            </p>
          ))}
        </div>
        <div className="offer-detail">
          <h3>What&apos;s included:</h3>
          <ul className="offer-list">
            {included.map((item) => (
              <li key={item}>
                <CircleCheck size={20} aria-hidden /> {item}
              </li>
            ))}
          </ul>
          <div className="offer-why">
            <h3>{whyTitle}</h3>
            <p>{why}</p>
          </div>
        </div>
      </section>
    </div>
  );
}
