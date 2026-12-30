"use client";

import { useState } from "react";

const COMPOSER = "https://www.linkedin.com/feed/?shareActive=true";
/** A post longer than this is shown folded, as LinkedIn does. */
const FOLD_AT = 420;

/**
 * A post as it will read, with an Edit button that turns it into a text box.
 * The box grows with its text, so nothing is cut off.
 */
export function PostEditor({ body, max, save }: { body: string; max: number; save: (formData: FormData) => void | Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(body);
  const count = (n: number) => `${n.toLocaleString("en-US")} of ${max.toLocaleString("en-US")} characters`;

  if (!editing) {
    const long = body.length > FOLD_AT;
    return (
      <div className="post-view">
        <p className={`post-body${long && !open ? " folded" : ""}`}>{body}</p>
        <div className="post-foot">
          <span className="muted small">{count(body.length)}</span>
          <span className="post-foot-actions">
            {long && (
              <button type="button" className="linkish" onClick={() => setOpen(!open)}>
                {open ? "Show less" : "Show more"}
              </button>
            )}
            <button type="button" className="linkish" onClick={() => setEditing(true)}>
              Edit
            </button>
          </span>
        </div>
      </div>
    );
  }
  return (
    <form action={save} className="post-view">
      <textarea name="body" value={text} onChange={(e) => setText(e.target.value)} aria-label="Post text" autoFocus />
      <div className="post-foot">
        <span className={`small ${text.length > max ? "error" : "muted"}`}>{count(text.length)}</span>
        <span className="post-foot-actions">
          <button
            type="button"
            className="mini quiet"
            onClick={() => {
              setText(body);
              setEditing(false);
            }}
          >
            Cancel
          </button>
          <button className="mini" disabled={text === body || text.trim().length === 0 || text.length > max}>
            Save edits
          </button>
        </span>
      </div>
    </form>
  );
}

/** Copies the approved text and opens LinkedIn's own composer. The person pastes and posts it there. */
export function CopyAndOpen({ body, quiet = false }: { body: string; quiet?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const go = async () => {
    try {
      await navigator.clipboard.writeText(body);
      setState("copied");
      window.open(COMPOSER, "_blank", "noopener,noreferrer");
    } catch {
      setState("failed");
    }
  };
  return (
    <>
      <button type="button" className={quiet ? "secondary" : undefined} onClick={go}>
        {state === "copied" ? "Copied. Paste it on LinkedIn" : "Copy and open LinkedIn"}
      </button>
      {state === "failed" && <span className="error small">Could not copy. Select the text and copy it by hand.</span>}
    </>
  );
}
