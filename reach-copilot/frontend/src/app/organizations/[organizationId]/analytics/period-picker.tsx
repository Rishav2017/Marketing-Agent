"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { DEFAULT_PRESET, PRESETS, problemWith, type Period } from "./period";

const OPTIONS = [...PRESETS, { value: "custom", label: "Choose days" }] as const;

interface PeriodPickerProps {
  preset: string | null;
  period: Period;
  /** Sets values of the address, and removes those that are null. */
  onChange: (changes: Record<"days" | "from" | "to", string | null>) => void;
}

export function PeriodPicker({ preset, period, onChange }: PeriodPickerProps) {
  const [isChoosing, setIsChoosing] = useState(preset === null);
  const [days, setDays] = useState(period);
  const [problem, setProblem] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-start">
      <div className="sm:w-48">
        <FormField label="Period">
          <Select
            options={OPTIONS}
            value={isChoosing ? "custom" : (preset ?? "custom")}
            onValueChange={(value) => {
              setProblem(null);
              setIsChoosing(value === "custom");
              if (value === "custom") setDays(period);
              else onChange({ days: value === DEFAULT_PRESET ? null : value, from: null, to: null });
            }}
          />
        </FormField>
      </div>
      {isChoosing && (
        <form
          noValidate
          className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-start"
          onSubmit={(event) => {
            event.preventDefault();
            const found = problemWith(days);
            setProblem(found);
            if (!found) onChange({ days: null, from: days.firstDay, to: days.lastDay });
          }}
        >
          <div className="sm:w-44">
            <FormField label="First day" error={problem ?? undefined}>
              <Input
                type="date"
                value={days.firstDay}
                onChange={(event) => setDays({ ...days, firstDay: event.target.value })}
              />
            </FormField>
          </div>
          <div className="sm:w-44">
            <FormField label="Last day">
              <Input
                type="date"
                value={days.lastDay}
                onChange={(event) => setDays({ ...days, lastDay: event.target.value })}
              />
            </FormField>
          </div>
          <div className="sm:pt-6.5">
            <Button type="submit" variant="secondary">
              Show these days
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
