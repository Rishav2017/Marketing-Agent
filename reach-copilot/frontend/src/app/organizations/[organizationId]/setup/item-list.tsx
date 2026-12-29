import { Plus } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { newItem, type DraftItem } from "./draft";
import { ItemRow } from "./item-row";

interface ItemListProps {
  title: string;
  /** What one item is called, in lower case. */
  one: string;
  items: DraftItem[];
  alreadySaved?: string[];
  problems: Record<string, string>;
  problem?: string;
  markNew: boolean;
  onChange: (items: DraftItem[]) => void;
}

export function ItemList({
  title,
  one,
  items,
  alreadySaved = [],
  problems,
  problem,
  markNew,
  onChange,
}: ItemListProps) {
  const addButton = useRef<HTMLButtonElement>(null);
  const problemId = useId();
  const [added, setAdded] = useState<string | null>(null);

  function add() {
    const item = newItem();
    setAdded(item.id);
    onChange([...items, item]);
  }

  return (
    <div
      role="group"
      aria-label={title}
      aria-describedby={problem ? problemId : undefined}
      className="flex flex-col gap-3"
    >
      <h3 className="font-semibold">{title}</h3>
      {alreadySaved.length > 0 && (
        <details>
          <summary className="focus-ring cursor-pointer rounded-small text-muted">
            {alreadySaved.length} already saved. They stay as they are.
          </summary>
          <p className="mt-1 wrap-anywhere">{alreadySaved.join(", ")}</p>
        </details>
      )}
      {problem && (
        <p id={problemId} role="alert" className="text-small text-danger-ink">
          {problem}
        </p>
      )}
      {items.map((item, index) => {
        const name = `${one} ${index + 1}`;
        return (
          <ItemRow
            key={item.id}
            item={item}
            name={name}
            label={<span className="sr-only first-letter:uppercase">{name}</span>}
            error={problems[item.id]}
            autoFocus={item.id === added}
            markNew={markNew}
            onChange={(text) =>
              onChange(items.map((other) => (other.id === item.id ? { ...other, text } : other)))
            }
            onEnter={add}
            onRemove={() => {
              onChange(items.filter((other) => other.id !== item.id));
              addButton.current?.focus();
            }}
          />
        );
      })}
      <div>
        <Button ref={addButton} variant="secondary" size="sm" onClick={add}>
          <Plus aria-hidden className="size-4" />
          Add {one}
        </Button>
      </div>
    </div>
  );
}
