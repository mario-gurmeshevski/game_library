"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  LuEraser,
  LuMessageCircle,
  LuSendHorizontal,
  LuX,
} from "react-icons/lu";
import { errorMessage, getJson, postJson } from "@/lib/apiClient";
import { inputClass, ringEmerald } from "@/lib/ui";
import type {
  AiChatMessage,
  AiChatResponse,
  AiChatStatus,
} from "@/lib/types";

// How much prior conversation rides along - a recent window is plenty for follow-up questions without pushing large transcripts through the request-size cap on every send.
const HISTORY_SENT = 8;

// "error" renders as its own bubble style so a failed request stays visible in the flow instead of vanishing into the console.
interface ChatEntry {
  role: "user" | "assistant" | "error";
  content: string;
}

const BUBBLE_CLASS: Record<ChatEntry["role"], string> = {
  user: "self-end rounded-lg bg-emerald-500/15 px-3 py-1.5 text-sm text-emerald-100",
  assistant:
    "self-start rounded-lg bg-zinc-800/70 px-3 py-1.5 text-sm text-zinc-200",
  error: "self-start rounded-lg px-1 py-0.5 text-xs text-red-400",
};

/**
 * The floating AI assistant: a circle fixed bottom-right that expands into a chat panel in place.
 * Mounted once in the root layout so the conversation survives route navigation.
 * Renders nothing until GET /api/ai/chat reports availability - the Settings kill-switch and a missing endpoint/model both hide it entirely.
**/
export default function ChatWidget() {
  // null = status not loaded yet; render nothing so the circle never flashes before the check lands.
  const [available, setAvailable] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const status = await getJson<AiChatStatus>("/api/ai/chat");
        if (!cancelled) setAvailable(status.available);
      } catch (err) {
        // An unreachable status check degrades to "hidden" - showing a broken widget helps nobody.
        console.error("Failed to load AI assistant status", err);
        if (!cancelled) setAvailable(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      /**
       * A dialog open on top of the chat (e.g. the bulk-pick review modal) owns the first Esc press - every layer listens on window, so defer to the innermost one.
       * The chat panel is a dialog itself (checked via ref, not aria-label, so a label reword can't silently break the guard).
      **/
      const panel = panelRef.current;
      const foreignDialog = [...document.querySelectorAll('[role="dialog"]')].some(
        (el) => el !== panel,
      );
      if (!foreignDialog) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  /**
   * Depends on `open` as well as `entries`: the panel unmounts while closed,
   * so without it a long transcript would reopen scrolled to the top (oldest messages) instead of the latest reply.
  **/
  useEffect(() => {
    if (!open) return;
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [open, entries]);

  const send = useCallback(async () => {
    const message = input.trim();
    if (!message || busy) return;
    setInput("");
    setBusy(true);
    setEntries((prev) => [...prev, { role: "user", content: message }]);
    try {
      // `entries` still holds the pre-send transcript, which is exactly the history the request wants.
      const history: AiChatMessage[] = entries
        .filter((entry) => entry.role !== "error")
        .slice(-HISTORY_SENT)
        .map((entry) => ({
          role: entry.role as "user" | "assistant",
          content: entry.content,
        }));
      const data = await postJson<AiChatResponse>("/api/ai/chat", {
        message,
        history,
      });
      setEntries((prev) => [
        ...prev,
        { role: "assistant", content: data.reply },
      ]);
    } catch (err) {
      console.error("AI chat request failed", err);
      setEntries((prev) => [
        ...prev,
        {
          role: "error",
          content: errorMessage(err, "The assistant could not answer"),
        },
      ]);
    } finally {
      setBusy(false);
    }
  }, [busy, entries, input]);

  if (available !== true) return null;

  return (
    // Mobile sits above the fixed bottom tab bar (z-30) plus the home-indicator inset; desktop parks in the corner.
    <div className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-4 z-40 flex flex-col items-end gap-3 md:bottom-6">
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-label="AI game assistant"
            className="flex h-[min(30rem,65dvh)] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-xl"
            style={{ transformOrigin: "bottom right" }}
            initial={{ opacity: 0, y: 10, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.97 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
          >
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
            <div className="min-w-0">
              <h2 className="text-sm font-medium text-zinc-200">Ask your library</h2>
              <p className="truncate text-xs text-zinc-500">
                AI recommendations from your games
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setEntries([])}
                disabled={entries.length === 0 || busy}
                aria-label="Clear conversation"
                title="Clear conversation"
                className="rounded-md p-2 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-50"
              >
                <LuEraser size={16} aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close chat"
                className="rounded-md p-2 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
              >
                <LuX size={16} aria-hidden />
              </button>
            </div>
          </div>

          <div
            ref={listRef}
            className="flex flex-1 flex-col gap-2 overflow-y-auto p-3"
          >
            {entries.length === 0 && !busy && (
              <p className="my-auto px-2 text-center text-xs leading-5 text-zinc-500">
                Ask for a recommendation - e.g. &ldquo;a co-op game for 2
                players&rdquo; or &ldquo;something like Zelda&rdquo;
              </p>
            )}
            {entries.map((entry, i) => (
              <p
                key={`${entry.role}-${i}`}
                className={`max-w-[85%] whitespace-pre-wrap ${BUBBLE_CLASS[entry.role]}`}
              >
                {entry.content}
              </p>
            ))}
            {busy && (
              <p className="self-start animate-pulse rounded-lg bg-zinc-800/70 px-3 py-1.5 text-sm text-zinc-400">
                Thinking…
              </p>
            )}
          </div>

          <form
            className="flex gap-2 border-t border-zinc-800 p-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="What should we play?"
              autoComplete="off"
              className={inputClass}
            />
            <button
              type="submit"
              disabled={busy || input.trim() === ""}
              aria-label="Send message"
              className={`h-11 shrink-0 rounded-lg px-3 transition-colors disabled:opacity-50 md:h-10 ${ringEmerald}`}
            >
              <LuSendHorizontal size={16} aria-hidden />
            </button>
          </form>
          </motion.div>
        )}
      </AnimatePresence>

      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={open ? "Close AI chat" : "Open AI chat"}
        aria-expanded={open}
        className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-300 shadow-lg ring-1 ring-emerald-500/40 transition-colors hover:bg-emerald-500/30 active:bg-emerald-500/30"
      >
        {open ? (
          <LuX size={20} aria-hidden />
        ) : (
          <LuMessageCircle size={20} aria-hidden />
        )}
      </button>
    </div>
  );
}
