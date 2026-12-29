"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { newBrainChat, sendBrainMessage } from "@/app/actions";
import { Icon } from "@/app/ui";

export type PanelMessage = { id: string; role: "user" | "assistant"; content: string; proposalId: string | null };

const ERRORS: Record<string, string> = {
  empty: "Type a message first.",
  "too-long": "That message is too long. Keep it under 2,000 characters.",
  budget: "The weekly budget across all agents is used up, so the brain cannot answer until older spend ages out.",
  limit: "You have reached today's message limit. Try again tomorrow.",
  failed: "The brain could not answer just now. Try again.",
};
const STARTERS = ["What should I do this week?", "What have the agents found so far?", "Suggest an article I should write next"];
const STORE = "markie.chat.open";

export function ChatPanel({ initial }: { initial: PanelMessage[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(true);
  const [messages, setMessages] = useState(initial);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const end = useRef<HTMLDivElement>(null);

  // Closed on small screens and when the person closed it before.
  useEffect(() => {
    const saved = window.localStorage.getItem(STORE);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from the browser after the first render
    if (saved === "0" || (saved === null && window.innerWidth < 1200)) setOpen(false);
  }, []);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, pending, open]);

  const toggle = (next: boolean) => {
    setOpen(next);
    window.localStorage.setItem(STORE, next ? "1" : "0");
  };

  const send = (text: string) => {
    const message = text.trim();
    if (!message || pending) return;
    setError(null);
    setDraft("");
    setMessages((m) => [...m, { id: `pending-${m.length}`, role: "user", content: message, proposalId: null }]);
    start(async () => {
      try {
        const result = await sendBrainMessage(message);
        setMessages(result.messages.map((m) => ({ id: m.id, role: m.role, content: m.content, proposalId: m.proposalId })));
        if (result.error) setError(ERRORS[result.error] ?? ERRORS.failed);
        // A reply can add a suggestion: bring the To Do count and list up to date.
        router.refresh();
      } catch {
        setError(ERRORS.failed);
      }
    });
  };

  const clear = () =>
    start(async () => {
      await newBrainChat();
      setMessages([]);
      setError(null);
    });

  if (!open) {
    return (
      <button className="chat-open" onClick={() => toggle(true)} aria-label="Open the chat with the brain">
        <Icon name="chat" /> Ask the brain
      </button>
    );
  }

  return (
    <aside className="chat" aria-label="Chat with the brain">
      <header className="chat-head">
        <div>
          <strong>Brain</strong> <span className="dot" aria-hidden />
          <div className="muted small">Answers from what your agents found. Starts nothing without your approval.</div>
        </div>
        <div className="chat-tools">
          <button className="icon-btn" onClick={clear} disabled={pending || messages.length === 0} title="New chat" aria-label="New chat">
            <Icon name="plus" />
          </button>
          <button className="icon-btn" onClick={() => toggle(false)} title="Hide" aria-label="Hide the chat">
            <Icon name="minus" />
          </button>
        </div>
      </header>

      <div className="chat-log" aria-live="polite">
        {messages.length === 0 && !pending && (
          <div className="chat-empty">
            <p className="muted">Ask about your marketing, or ask for a next step. Try:</p>
            {STARTERS.map((s) => (
              <button key={s} className="secondary starter" onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`msg ${m.role}`}>
            <div className="bubble">{m.content}</div>
            {m.proposalId && (
              <Link className="msg-link" href="/brain">
                <Icon name="check" size={14} /> Added to your To Do list. Review it →
              </Link>
            )}
          </div>
        ))}
        {pending && (
          <div className="msg assistant">
            <div className="bubble thinking">Thinking…</div>
          </div>
        )}
        {error && <p className="error small">{error}</p>}
        <div ref={end} />
      </div>

      <form
        className="chat-box"
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(draft);
            }
          }}
          placeholder="Ask me anything…"
          aria-label="Message to the brain"
          rows={3}
          maxLength={2000}
        />
        <button type="submit" className="send" disabled={pending || !draft.trim()} aria-label="Send">
          <Icon name="send" />
        </button>
      </form>
    </aside>
  );
}
