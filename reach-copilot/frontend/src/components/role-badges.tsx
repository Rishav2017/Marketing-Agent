import { Badge } from "@/components/ui/badge";
import { ROLES, type Role } from "@/lib/roles";

export function RoleBadges({ roles }: { roles: readonly Role[] }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {roles.map((role) => (
        <Badge key={role}>{ROLES[role].label}</Badge>
      ))}
    </span>
  );
}
