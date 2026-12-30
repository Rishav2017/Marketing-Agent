import {
  BookOpen,
  ChartColumn,
  Clock,
  LayoutDashboard,
  MessagesSquare,
  Plug,
  Scale,
  Send,
  Settings,
  Sparkles,
  SquarePen,
  TrendingUp,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { Permission } from "@/lib/organization";

export interface NavigationEntry {
  label: string;
  /** Below the organization's own address. */
  path: string;
  icon: LucideIcon;
  /** Leave out for pages every member may open. */
  needs?: Permission;
  /** The letter after "g" that opens it from the keyboard. */
  shortcut?: string;
}

/** The sidebar, in order. Each permission is the one the backend asks for to read that page. */
export const navigation: NavigationEntry[] = [
  { label: "Overview", path: "", icon: LayoutDashboard, shortcut: "h" },
  { label: "Opportunities", path: "/opportunities", icon: MessagesSquare, needs: "view_work", shortcut: "o" },
  { label: "Ranking Threads", path: "/ranking", icon: TrendingUp, needs: "view_work", shortcut: "r" },
  { label: "Fresh Threads", path: "/fresh", icon: Clock, needs: "view_work", shortcut: "f" },
  { label: "Reply Studio", path: "/replies", icon: SquarePen, needs: "view_work", shortcut: "s" },
  { label: "Knowledge Base", path: "/knowledge", icon: BookOpen, needs: "view_work", shortcut: "k" },
  { label: "Subreddit Rules", path: "/policies", icon: Scale, needs: "view_work", shortcut: "p" },
  { label: "Published Replies", path: "/published", icon: Send, needs: "view_work" },
  { label: "Analytics", path: "/analytics", icon: ChartColumn, needs: "view_analytics" },
  { label: "AI Visibility", path: "/visibility", icon: Sparkles, needs: "view_analytics" },
  // Any member may see who else is one.
  { label: "Team", path: "/team", icon: Users },
  { label: "Integrations", path: "/integrations", icon: Plug, needs: "manage_integrations" },
  // The product and its keywords are read with view_work. Changing them needs more.
  { label: "Settings", path: "/settings", icon: Settings, needs: "view_work" },
];

/** "page" for the page itself, "true" for a page below it, such as one opportunity. */
export function currentMark(pathname: string, href: string, path: string) {
  if (pathname === href) return "page";
  // Every page is below the overview, so it is only marked when it is open itself.
  return path !== "" && pathname.startsWith(`${href}/`) ? "true" : undefined;
}
