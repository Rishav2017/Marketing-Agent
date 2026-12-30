import Link from "next/link";
import { Attention } from "@/components/attention";
import { linkClass } from "@/components/ui/link-class";
import { useOrganization } from "@/lib/organization";
import type { MissingItem, Reply } from "../reply-api";

/** Everything that stops the work, each with the place that changes it. */
export function Missing({ reply, community }: { reply: Reply; community: string | null }) {
  const { missing } = reply;
  if (missing.length === 0) return null;
  return (
    <Attention>
      <h2 className="font-semibold">
        {missing.some((item) => item.stops_research)
          ? "Missing before work can start"
          : missing.some((item) => item.stops_writing)
            ? "No reply can be written here"
            : "The AI cannot write drafts here"}
      </h2>
      <ul className="flex flex-col gap-2">
        {missing.map((item) => (
          <li key={item.code} className="flex flex-col items-start">
            <span>{item.message}</span>
            <Fix item={item} community={community} hasPosters={reply.posters.length > 0} />
          </li>
        ))}
      </ul>
    </Attention>
  );
}

interface FixProps {
  item: MissingItem;
  community: string | null;
  hasPosters: boolean;
}

function Fix({ item, community, hasPosters }: FixProps) {
  const { can, pagePath } = useOrganization();
  switch (item.code) {
    case "thread_text":
      return can("edit_drafts") ? (
        <a href="#thread-text" className={linkClass}>
          Add the text
        </a>
      ) : (
        <span>An Owner or a Reviewer can add it.</span>
      );
    case "community":
      return can("manage_discovery") ? (
        <Link href={pagePath("/opportunities")} className={linkClass}>
          Add the thread again by its full link
        </Link>
      ) : (
        <span>An Owner or a Researcher can add the thread again by its full link.</span>
      );
    case "poster":
      if (hasPosters) {
        return can("edit_drafts") ? (
          <a href="#posting" className={linkClass}>
            Choose who posts
          </a>
        ) : (
          <span>An Owner or a Reviewer can choose.</span>
        );
      }
      return can("manage_team") || can("publish_replies") ? (
        <Link href={pagePath("/settings/identities")} className={linkClass}>
          Set up a posting identity
        </Link>
      ) : (
        <span>A Publisher can set up a posting identity in the settings.</span>
      );
    default:
      return community ? (
        <Link href={pagePath(`/policies/${community.toLowerCase()}`)} className={linkClass}>
          Open the rules of r/{community}
        </Link>
      ) : null;
  }
}
