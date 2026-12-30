import { Lock } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";

export function NoAccess() {
  return (
    <EmptyState
      icon={<Lock aria-hidden />}
      title="Your role cannot see replies"
      description="Ask an Owner or an Admin of this organization to change your role."
    />
  );
}
