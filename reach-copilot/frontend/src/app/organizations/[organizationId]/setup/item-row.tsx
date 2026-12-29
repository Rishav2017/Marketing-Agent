import { X } from "lucide-react";
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Fact } from "./data";
import { sourceOf, type DraftItem } from "./draft";

export function OriginBadge({ origin }: { origin: Fact["origin"] }) {
  if (origin === "website") return <Badge tone="accent">Found on your website</Badge>;
  if (origin === "ai_suggestion") return <Badge tone="warning">AI suggestion</Badge>;
  return <Badge>Your own</Badge>;
}

interface ItemRowProps {
  item: DraftItem;
  label: ReactNode;
  /** The same as plain text, to tell the buttons apart. */
  name: string;
  error?: string;
  multiline?: boolean;
  autoFocus?: boolean;
  /** Mark suggestions that are not in the saved profile. */
  markNew: boolean;
  onChange: (text: string) => void;
  onEnter?: () => void;
  onRemove?: () => void;
}

/** One editable text with where it came from. Quotes are other people's text: never a link. */
export function ItemRow({
  item,
  label,
  name,
  error,
  multiline,
  autoFocus,
  markNew,
  onChange,
  onEnter,
  onRemove,
}: ItemRowProps) {
  const [open, setOpen] = useState(false);
  const quoteId = useId();
  const source = sourceOf(item);
  const filled = item.text.trim() !== "";
  // Only after reading the website again: the saved text and a different suggestion.
  const others = item.sources.length > 1 ? item.sources.filter((other) => other !== source) : [];

  const control = {
    value: item.text,
    autoFocus,
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
  };
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) onEnter?.();
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <FormField label={label} error={error}>
            {multiline ? (
              <Textarea {...control} />
            ) : (
              <Input {...control} onKeyDown={onKeyDown} />
            )}
          </FormField>
        </div>
        {onRemove && (
          <IconButton
            label={`Remove ${name}`}
            icon={<X aria-hidden />}
            className="mt-2"
            onClick={onRemove}
          />
        )}
      </div>
      {filled && (
        <div className="flex flex-wrap items-center gap-2">
          <OriginBadge origin={source?.origin ?? "user"} />
          {markNew && source && !source.saved && <Badge tone="success">New</Badge>}
          {source?.quote && (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`${open ? "Hide" : "Show"} quote for ${name}`}
              aria-expanded={open}
              aria-controls={quoteId}
              onClick={() => setOpen(!open)}
            >
              {open ? "Hide quote" : "Show quote"}
            </Button>
          )}
        </div>
      )}
      {source?.quote && (
        <div
          id={quoteId}
          hidden={!open}
          className="flex flex-col gap-1 border-l-2 border-line pl-3 text-small wrap-anywhere"
        >
          <blockquote>{source.quote}</blockquote>
          {source.page_url && <p className="text-muted">From {source.page_url}</p>}
        </div>
      )}
      {others.map((other) => (
        <div
          key={other.saved ? "saved" : "suggested"}
          className="flex flex-wrap items-center gap-2 text-small"
        >
          <p className="min-w-0 wrap-anywhere">
            <span className="text-muted">{other.saved ? "Saved now: " : "New suggestion: "}</span>
            {other.text}
          </p>
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Use this for ${name}`}
            onClick={() => onChange(other.text)}
          >
            Use this
          </Button>
        </div>
      ))}
    </div>
  );
}
