import { Offer } from "../offer";

export const metadata = { title: "Directory Submission" };

export default function DirectorySubmissionPage() {
  return (
    <Offer
      accent="Directory Submission"
      rest="Service"
      intro="Build your site's authority. We submit your website to more than 350 directories, so it earns backlinks and is easier to find."
      plan="Directory Submission"
      badge="Boost DR"
      price="$500"
      per="/one-time"
      action="Get Started Now"
      notes={[
        "More backlinks, and a stronger base for your SEO.",
        "Submissions are made from an inbox we manage. For each directory, the login is shared with you in a tracking sheet so you can reach your listing.",
      ]}
      included={[
        "Submission to 350+ directories",
        "Backlinks from relevant directories",
        "Stronger domain authority and trust",
        "More visibility and referral traffic",
      ]}
      whyTitle="Why directory submissions?"
      why="Directory listings add to your backlink profile and help people and search engines find you. We choose directories that fit your product where they exist; some listings go to general business directories instead."
    />
  );
}
