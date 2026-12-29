"use client";

import { Select as BaseSelect } from "@base-ui/react/select";
import clsx from "clsx";
import { Check, ChevronDown } from "lucide-react";
import { useImperativeHandle, useRef, type Ref } from "react";
import { controlClass } from "./control-class";
import { menuItemClass, popupClass } from "./popup-class";

export interface SelectOption<Value extends string> {
  value: Value;
  label: string;
  disabled?: boolean;
}

interface SelectProps<Value extends string> {
  options: readonly SelectOption<Value>[];
  value?: Value | null;
  defaultValue?: Value;
  onValueChange?: (value: Value) => void;
  onBlur?: () => void;
  placeholder?: string;
  name?: string;
  disabled?: boolean;
  required?: boolean;
  ref?: Ref<HTMLButtonElement>;
  /** Only when there is no FormField giving it a visible label. */
  "aria-label"?: string;
}

export function Select<Value extends string>({
  options,
  onValueChange,
  onBlur,
  placeholder = "Choose one",
  ref,
  "aria-label": ariaLabel,
  ...rootProps
}: SelectProps<Value>) {
  const trigger = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => trigger.current!);

  /** The list needs a name of its own. Base UI only names the button. */
  function nameList(list: HTMLElement | null) {
    for (const name of ["aria-label", "aria-labelledby"]) {
      const value = trigger.current?.getAttribute(name);
      if (value) list?.setAttribute(name, value);
    }
  }

  return (
    <BaseSelect.Root
      {...rootProps}
      items={options}
      onValueChange={(value) => {
        if (value !== null) onValueChange?.(value);
      }}
    >
      <BaseSelect.Trigger
        ref={trigger}
        onBlur={onBlur}
        aria-label={ariaLabel}
        className={clsx(controlClass, "flex h-control items-center justify-between gap-2 text-left")}
      >
        <BaseSelect.Value
          placeholder={placeholder}
          className="truncate data-placeholder:text-muted in-data-disabled:text-disabled!"
        />
        <BaseSelect.Icon className="shrink-0">
          <ChevronDown aria-hidden className="size-4" />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner sideOffset={4} alignItemWithTrigger={false} className="z-10 outline-none">
          <BaseSelect.Popup className={clsx(popupClass, "min-w-(--anchor-width)")}>
            <BaseSelect.List
              ref={nameList}
              className="max-h-(--available-height) overflow-y-auto p-1"
            >
              {options.map((option) => (
                <BaseSelect.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                  className={clsx(menuItemClass, "justify-between")}
                >
                  <BaseSelect.ItemText>{option.label}</BaseSelect.ItemText>
                  <BaseSelect.ItemIndicator>
                    <Check aria-hidden className="size-4 text-accent-ink" />
                  </BaseSelect.ItemIndicator>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
