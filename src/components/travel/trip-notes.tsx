"use client";

import { useEffect, useRef, useState } from "react";
import { NotebookPen, Check, Loader2 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useHubMutation } from "@/lib/hub-react";
import { HUB_SESSION_EVENT, HUB_SESSION_STORAGE_KEY } from "@/lib/hub-session-events";

type SaveState = "idle" | "saving" | "saved" | "uncertain";
type SaveRequest = { value: string; revision: number };

/** Serializes autosaves and retains the original revision on an uncertain call. */
export function TripNotes({ tripId, notes, notesRevision = 0 }: { tripId: Id<"trips">; notes?: string; notesRevision?: number }) {
  const updateTrip = useHubMutation(api.trips.update);
  const [draft, setDraft] = useState(notes ?? "");
  const [state, setState] = useState<SaveState>("idle");
  const [locked, setLocked] = useState(false);
  const [awaiting, setAwaiting] = useState(false);
  const draftRef = useRef(notes ?? "");
  const baseRef = useRef({ value: notes ?? "", revision: notesRevision });
  const dirtyRef = useRef(false);
  const pendingRef = useRef<SaveRequest | null>(null);
  const failedRef = useRef<SaveRequest | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(false);
  const lockedRef = useRef(false);
  const generationRef = useRef(0);

  useEffect(() => {
    if (!dirtyRef.current && !pendingRef.current && !failedRef.current) {
      const value = notes ?? "";
      baseRef.current = { value, revision: notesRevision };
      draftRef.current = value;
      setDraft(value);
    }
  }, [notes, notesRevision]);

  useEffect(() => {
    mountedRef.current = true;
    function changeSession(authenticated: boolean | undefined) {
      if (authenticated === false) {
        generationRef.current++; lockedRef.current = true;
        if (timerRef.current) clearTimeout(timerRef.current);
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
        if (pendingRef.current) failedRef.current = pendingRef.current;
        setLocked(true);
        if (dirtyRef.current || pendingRef.current) setState("uncertain");
      } else if (authenticated === true) {
        lockedRef.current = false; setLocked(false);
      }
    }
    const local = (event: Event) => changeSession((event as CustomEvent<{ authenticated?: boolean }>).detail?.authenticated);
    const storage = (event: StorageEvent) => {
      if (event.key !== HUB_SESSION_STORAGE_KEY || !event.newValue) return;
      try { changeSession(JSON.parse(event.newValue).authenticated); } catch { /* Ignore malformed notifications. */ }
    };
    window.addEventListener(HUB_SESSION_EVENT, local);
    window.addEventListener("storage", storage);
    return () => {
      // Advance the current generation deliberately to fence late responses.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      mountedRef.current = false; generationRef.current++;
      if (timerRef.current) clearTimeout(timerRef.current);
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      window.removeEventListener(HUB_SESSION_EVENT, local);
      window.removeEventListener("storage", storage);
    };
  }, []);

  function schedule() {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => { timerRef.current = null; void flush(); }, 700);
  }
  async function send(request: SaveRequest) {
    if (pendingRef.current || lockedRef.current || !mountedRef.current) return;
    const generation = generationRef.current;
    pendingRef.current = request; setAwaiting(true); setState("saving");
    try {
      await updateTrip({ tripId, patch: { notes: request.value }, expectedNotesRevision: request.revision });
      if (!mountedRef.current || generation !== generationRef.current) return;
      baseRef.current = { value: request.value, revision: request.revision + 1 };
      failedRef.current = null;
      if (draftRef.current !== request.value) { dirtyRef.current = true; pendingRef.current = null; schedule(); }
      else {
        dirtyRef.current = false; setState("saved");
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
        savedTimerRef.current = setTimeout(() => setState("idle"), 1800);
      }
    } catch {
      if (mountedRef.current && generation === generationRef.current) { failedRef.current = request; setState("uncertain"); }
    } finally {
      if (pendingRef.current === request) pendingRef.current = null;
      if (mountedRef.current) setAwaiting(false);
    }
  }
  async function flush() {
    if (pendingRef.current || failedRef.current || lockedRef.current || !mountedRef.current) return;
    const value = draftRef.current, base = baseRef.current;
    if (value === base.value) { dirtyRef.current = false; setState("idle"); return; }
    await send({ value, revision: base.revision });
  }
  function onChange(value: string) {
    draftRef.current = value; dirtyRef.current = true; setDraft(value);
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
    if (!pendingRef.current && !failedRef.current && !lockedRef.current) { setState("saving"); schedule(); }
  }
  function retry() {
    if (lockedRef.current || pendingRef.current) return;
    if (failedRef.current) void send(failedRef.current);
    else void flush();
  }

  if (locked) return <p role="status" className="text-[12px] text-paper-faint">Vault sign-in required.</p>;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-paper-faint">
          <NotebookPen className="h-3.5 w-3.5 text-brass/80" /> Notes
        </p>
        <span className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.12em] text-paper-faint">
          {state === "saving" && <><Loader2 className="h-3 w-3 animate-spin" /> Saving…</>}
          {state === "saved" && <><Check className="h-3 w-3 text-emerald-soft" /> Saved</>}
        </span>
      </div>
      <textarea value={draft} onChange={(e) => onChange(e.target.value)} placeholder="Reservations, confirmation numbers, packing reminders, links…" rows={6} className="w-full resize-y rounded-lg border border-rule-soft/50 bg-ink-2/40 px-3 py-2 text-[12px] leading-relaxed text-paper placeholder:text-paper-faint outline-none focus:border-brass/50 transition-colors" />
      {state === "uncertain" && <div className="space-y-1 text-[11px] text-amber">
        <p role="alert">Notes could not be confirmed. Review the current notes before retrying. <button type="button" disabled={awaiting} className="underline disabled:opacity-50" onClick={retry}>{awaiting ? "Waiting for earlier save" : "Retry previous save"}</button></p>
        <details><summary>Latest saved notes</summary><pre className="whitespace-pre-wrap break-words">{notes || "(empty)"}</pre></details>
      </div>}
    </div>
  );
}

export default TripNotes;
