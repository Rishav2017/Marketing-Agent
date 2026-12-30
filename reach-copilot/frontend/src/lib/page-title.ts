import { useEffect } from "react";

/** Names the tab after what the page shows, where the server cannot know it yet. */
export function usePageTitle(title: string) {
  useEffect(() => {
    const before = document.title;
    const ours = `${title} | Reach Copilot`;
    document.title = ours;
    return () => {
      // Next.js leaves the title alone when the next page has the same one.
      if (document.title === ours) document.title = before;
    };
  }, [title]);
}
