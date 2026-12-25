"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useHubMutation, useHubQuery } from "@/lib/hub-react";
import { HubConflictError } from "@/lib/hub-realtime-client";
import { HUB_SESSION_EVENT, HUB_SESSION_STORAGE_KEY } from "@/lib/hub-session-events";
import { BUDGET_JOURNAL_EVENT, BudgetJournalChanged, readBudgetJournal, writeBudgetJournal, type BudgetDraft, type BudgetJournal } from "@/lib/trip-budget-journal";

type Notice = "conflict" | "uncertain" | null;
type StorageProblem = "read" | "write" | "changed" | null;

/** A tab-scoped write-ahead record preserves the exact observed budget revision. */
export function useTripBudget(tripId: Id<"trips"> | null) {
  const { data: snapshot, error } = useHubQuery(api.trips.getBudget, tripId ? { tripId } : "skip");
  const update = useHubMutation(api.trips.update);
  const [draft, setDraft] = useState<BudgetDraft | null>(null);
  const [pending, setPending] = useState<BudgetDraft | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false), [locked, setLocked] = useState(false), [ready, setReady] = useState(false);
  const [storageProblem, setStorageProblem] = useState<StorageProblem>(null);
  const [confirmed, setConfirmed] = useState<{ value: number; minimumRevision: number } | null>(null);
  const draftRef = useRef<BudgetDraft | null>(null), pendingRef = useRef<BudgetDraft | null>(null);
  const journalRef = useRef<BudgetJournal | null>(null), rawRef = useRef<string | null>(null), origin = useRef({});
  const inFlight = useRef(false), mounted = useRef(false), lockedRef = useRef(false), generation = useRef(0);
  useEffect(() => {
    mounted.current = true;
    if (tripId) {
      try {
        const saved = readBudgetJournal(window.sessionStorage, tripId);
        journalRef.current = saved.journal; rawRef.current = saved.raw;
        draftRef.current = saved.journal.draft; pendingRef.current = saved.journal.pending;
        // Restore the external write-ahead record before enabling any controls.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setDraft(saved.journal.draft); setPending(saved.journal.pending); setConfirmed(null);
        setNotice(saved.journal.pending ? "uncertain" : saved.journal.notice); setStorageProblem(null);
      } catch { setStorageProblem("read"); }
    } else journalRef.current = null;
    setReady(true);
    function changeSession(authenticated: boolean | undefined) {
      if (authenticated === false) {
        generation.current++; lockedRef.current = true; setLocked(true);
        if (pendingRef.current) setNotice("uncertain");
      } else if (authenticated === true) { lockedRef.current = false; setLocked(false); }
    }
    const local = (event: Event) => changeSession((event as CustomEvent<{ authenticated?: boolean }>).detail?.authenticated);
    const storage = (event: StorageEvent) => {
      if (event.key !== HUB_SESSION_STORAGE_KEY || !event.newValue) return;
      try { changeSession(JSON.parse(event.newValue).authenticated); } catch { /* Ignore malformed notifications. */ }
    };
    const journalChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ tripId?: string; origin?: object }>).detail;
      if (detail?.tripId === tripId && detail.origin !== origin.current) setStorageProblem("changed");
    };
    window.addEventListener(HUB_SESSION_EVENT, local); window.addEventListener("storage", storage); window.addEventListener(BUDGET_JOURNAL_EVENT, journalChanged);
    return () => {
      mounted.current = false;
      // Fence the current request on unmount or a trip change.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      window.removeEventListener(HUB_SESSION_EVENT, local); window.removeEventListener("storage", storage); window.removeEventListener(BUDGET_JOURNAL_EVENT, journalChanged);
    };
  }, [tripId]);

  function persist(next: BudgetJournal): boolean {
    if (!tripId) return false;
    journalRef.current = next;
    try {
      rawRef.current = writeBudgetJournal(window.sessionStorage, tripId, rawRef.current, next);
      setStorageProblem(null);
      window.dispatchEvent(new CustomEvent(BUDGET_JOURNAL_EVENT, { detail: { tripId, origin: origin.current } }));
      return true;
    } catch (failure) { setStorageProblem(failure instanceof BudgetJournalChanged ? "changed" : "write"); return false; }
  }
  function restoreSaved() {
    if (!tripId || inFlight.current) return;
    try {
      const saved = readBudgetJournal(window.sessionStorage, tripId);
      journalRef.current = saved.journal; rawRef.current = saved.raw;
      draftRef.current = saved.journal.draft; pendingRef.current = saved.journal.pending;
      setDraft(saved.journal.draft); setPending(saved.journal.pending); setConfirmed(null);
      setNotice(saved.journal.pending ? "uncertain" : saved.journal.notice); setStorageProblem(null);
    } catch { setStorageProblem("read"); }
  }
  function retryStorage() { if (storageProblem === "read") restoreSaved(); else if (journalRef.current) persist(journalRef.current); }

  const waiting = !!confirmed && !!snapshot && snapshot.revision < confirmed.minimumRevision;
  const unavailable = !tripId || !ready || !!storageProblem || locked || !!error || !snapshot || waiting || busy || !!pending || !!notice;
  const budget = draft?.value ?? (waiting ? confirmed!.value : snapshot?.budgetGbp);
  function begin() {
    if (unavailable || !snapshot || !journalRef.current || draftRef.current) return;
    const next = { value: snapshot.budgetGbp ?? 0, original: snapshot.budgetGbp ?? null, revision: snapshot.revision };
    draftRef.current = next; setDraft(next); persist({ ...journalRef.current, draft: next, notice: null });
  }
  function pointerDown(event: PointerEvent<HTMLInputElement>) {
    begin();
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Synthetic or unsupported pointer. */ }
  }
  function change(value: number) {
    if (!Number.isFinite(value) || unavailable || !snapshot || !journalRef.current) return;
    const base = draftRef.current ?? { value: snapshot.budgetGbp ?? 0, original: snapshot.budgetGbp ?? null, revision: snapshot.revision };
    const next = { ...base, value };
    draftRef.current = next; setDraft(next); persist({ ...journalRef.current, draft: next, notice: null });
  }
  async function send(request: BudgetDraft) {
    if (!tripId || !journalRef.current || inFlight.current || lockedRef.current || !mounted.current) return;
    pendingRef.current = request; setPending(request);
    if (!persist({ ...journalRef.current, draft: request, pending: request, notice: "uncertain" })) { setNotice("uncertain"); return; }
    const currentGeneration = generation.current;
    inFlight.current = true; setBusy(true); setNotice(null);
    try {
      await update({ tripId, patch: { budgetGbp: request.value }, expectedBudgetRevision: request.revision });
      if (!mounted.current || generation.current !== currentGeneration || !journalRef.current) return;
      const next = { ...journalRef.current, draft: null, pending: null, notice: null } as BudgetJournal;
      if (!persist(next)) { journalRef.current = { ...next, draft: request, pending: request, notice: "uncertain" }; setNotice("uncertain"); return; }
      setConfirmed({ value: request.value, minimumRevision: request.revision + 1 });
      draftRef.current = null; pendingRef.current = null; setDraft(null); setPending(null);
    } catch (failure) {
      if (!mounted.current || generation.current !== currentGeneration || !journalRef.current) return;
      if (failure instanceof HubConflictError) {
        const next = { ...journalRef.current, pending: null, notice: "conflict" } as BudgetJournal;
        if (!persist(next)) { journalRef.current = { ...next, pending: request, notice: "uncertain" }; setNotice("uncertain"); return; }
        pendingRef.current = null; setPending(null); setNotice("conflict");
      } else setNotice("uncertain");
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }
  function clearDraft() {
    if (!journalRef.current) return;
    const next = { ...journalRef.current, draft: null, pending: null, notice: null } as BudgetJournal;
    if (!persist(next)) return;
    draftRef.current = null; pendingRef.current = null; setDraft(null); setPending(null); setNotice(null);
  }
  function commit() {
    const request = draftRef.current;
    if (!request || unavailable || inFlight.current) return;
    if (request.value === (request.original ?? 0)) { clearDraft(); return; }
    void send(request);
  }
  function toggle(value: number) { if (unavailable || inFlight.current) return; change(value); const request = draftRef.current; if (request && request.value !== (request.original ?? 0)) void send(request); }
  function cancel() { if (!inFlight.current && !pendingRef.current) clearDraft(); }
  function retry() { if (pendingRef.current && !inFlight.current && !storageProblem) void send(pendingRef.current); }
  function useLatest() { clearDraft(); }
  function applyDraft() {
    const request = draftRef.current;
    if (!request || !snapshot || !journalRef.current || snapshot.revision <= request.revision || inFlight.current || lockedRef.current || storageProblem) return;
    const next = { ...request, original: snapshot.budgetGbp ?? null, revision: snapshot.revision };
    draftRef.current = next; setDraft(next);
    if (next.value === (next.original ?? 0)) { clearDraft(); return; }
    if (!persist({ ...journalRef.current, draft: next, notice: null })) return;
    setNotice(null); void send(next);
  }
  return { snapshot, error, budget, draft, pending, notice, busy, locked, waiting, unavailable, storageProblem, retryStorage, restoreSaved, begin, pointerDown, change, commit, cancel, toggle, retry, useLatest, applyDraft };
}
