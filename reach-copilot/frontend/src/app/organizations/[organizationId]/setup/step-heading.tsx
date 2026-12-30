import { useEffect, useRef, type ReactNode } from "react";

/** Takes the focus when a step opens, so keyboard and screen reader users start at its top. */
export function StepHeading({ children }: { children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <h2 ref={heading} tabIndex={-1} className="text-heading font-semibold outline-none">
      {children}
    </h2>
  );
}
