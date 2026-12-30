"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format-date";
import { PositionChange } from "./google-position";
import type { Finding } from "./thread-api";

const SHOWN_AT_FIRST = 6;

/** The places a thread had in each ordinary search, newest check first. */
export function PositionHistory({ findings }: { findings: Finding[] }) {
  const ranked = findings.filter(({ position_history: history }) => history.length > 0);
  if (ranked.length === 0) {
    return <p className="text-muted">No position has been measured for this thread yet.</p>;
  }
  return (
    <div className="flex flex-col gap-5">
      {ranked.map((finding) => (
        <SearchHistory key={finding.query} finding={finding} />
      ))}
    </div>
  );
}

function SearchHistory({ finding: { query, position_history: history } }: { finding: Finding }) {
  const [showsAll, setShowsAll] = useState(false);
  const checks = history
    .map((check, index) => ({ ...check, before: history[index - 1]?.position ?? null }))
    .reverse();
  const shown = showsAll ? checks : checks.slice(0, SHOWN_AT_FIRST);
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="wrap-anywhere">
        <span className="text-muted">Search:</span> <span className="font-medium">{query}</span>
      </p>
      <div className="w-full">
        <Table label={`Positions for ${query}`}>
          <TableHead>
            <TableRow>
              <TableHeader>Checked</TableHeader>
              <TableHeader>Position</TableHeader>
              <TableHeader>Change</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {shown.map(({ checked_at: checkedAt, position, before }) => (
              <TableRow key={checkedAt}>
                <TableCell className="whitespace-nowrap">{formatDate(checkedAt)}</TableCell>
                <TableCell>{position ?? "Not on page one"}</TableCell>
                <TableCell>
                  {position !== null && before !== null && (
                    <PositionChange now={position} before={before} />
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {checks.length > SHOWN_AT_FIRST && !showsAll && (
        <Button variant="ghost" size="sm" onClick={() => setShowsAll(true)}>
          Show all {checks.length} checks
        </Button>
      )}
    </div>
  );
}
