import { ArrowRight } from "lucide-react";
import { Offer } from "../offer";

export const metadata = { title: "Human Curated Service" };

export default function HumanCuratedPage() {
  return (
    <Offer
      accent="Human Curated"
      rest="Service"
      intro="Add human editors to your content. Our team reviews and improves what the agents write before it goes out, so every article reads well and is built to rank."
      plan="Managed Service"
      badge="Human-powered"
      price="$1,399"
      per="/mo"
      action={
        <>
          Upgrade Now <ArrowRight size={20} aria-hidden />
        </>
      }
      notes={[
        <>
          <strong>Cancel anytime.</strong> From your dashboard, in a few clicks.
        </>,
      ]}
      included={[
        "Keywords placed by people, not only by the agent",
        "Every article edited by a human editor",
        "Titles and descriptions checked by an SEO specialist",
        "A person watching how you compare with competitors",
      ]}
      whyTitle="Why add human expertise?"
      why="The agents are quick at research and drafting. A person is better at judging what a searcher really wants, noticing what competitors changed, and deciding when a draft is good enough to publish. Together they get more articles onto page one."
    />
  );
}
