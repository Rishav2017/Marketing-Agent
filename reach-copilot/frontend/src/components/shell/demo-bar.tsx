"use client";

import { linkClass } from "@/components/ui/link-class";
import { useSession } from "@/lib/auth/session";

const PEOPLE = [
  { role: "owner", label: "Owner, who approves" },
  { role: "publisher", label: "Publisher, who posts" },
];

/** Says that this is a demo, and lets one visitor follow a reply from approval to posting. */
export function DemoBar() {
  const email = useSession().data?.email;
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-raised px-4 py-1.5 text-small text-muted sm:px-6">
      <p>
        Demo: all data is made up, and prepared texts stand in for the AI. Nothing is sent to
        Reddit.
      </p>
      <form action="/api/v1/demo" method="post" className="flex flex-wrap items-center gap-x-3">
        <span>View as:</span>
        {PEOPLE.map(({ role, label }) =>
          email === `demo-${role}@example.com` ? (
            <strong key={role} className="font-medium text-ink">
              {label}
            </strong>
          ) : (
            <button key={role} type="submit" name="person" value={role} className={linkClass}>
              {label}
            </button>
          ),
        )}
      </form>
    </div>
  );
}
