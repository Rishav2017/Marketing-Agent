/** Shared look of text inputs, textareas and select triggers. */
export const controlClass =
  "focus-ring w-full rounded-control border border-control bg-surface px-3 text-body text-ink transition-colors placeholder:text-muted " +
  // 16px text stops iOS zooming in when a field gets focus.
  "pointer-coarse:text-lead " +
  "not-data-disabled:hover:border-ink data-invalid:border-danger not-data-disabled:data-invalid:hover:border-danger-hover " +
  "data-disabled:cursor-not-allowed data-disabled:border-line data-disabled:bg-hover data-disabled:text-disabled data-disabled:placeholder:text-disabled";
