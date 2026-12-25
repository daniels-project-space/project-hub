"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useHubMutation, useHubQuery } from "@/lib/hub-react";
import { HubConflictError } from "@/lib/hub-realtime-client";
import { HUB_SESSION_EVENT, HUB_SESSION_STORAGE_KEY } from "@/lib/hub-session-events";

type Draft = { value: number; revision: number; original: number | undefined };
type Notice = "conflict" | "uncertain" | null;

/** Preserve the observed revision throughout one edit and never retry implicitly. */
export function useTripBudget(tripId: Id<"trips"> | null) {
  const { data: snapshot, error } = useHubQuery(api.trips.getBudget, tripId ? { tripId } : "skip");
  const update = useHubMutation(api.trips.update);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [confirmed, setConfirmed] = useState<{ value: number; minimumRevision: number } | null>(null);
  const draftRef = useRef<Draft | null>(null), pendingRef = useRef<Draft | null>(null);
  const inFlight = useRef(false), mounted = useRef(false), lockedRef = useRef(false), generation = useRef(0);
  useEffect(() => {
    mounted.current = true;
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
    window.addEventListener(HUB_SESSION_EVENT, local); window.addEventListener("storage", storage);
    return () => {
      mounted.current = false;
      // Fence the current request on unmount or a trip change.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      window.removeEventListener(HUB_SESSION_EVENT, local); window.removeEventListener("storage", storage);
    };
  }, [tripId]);

  const waiting = !!confirmed && !!snapshot && snapshot.revision < confirmed.minimumRevision;
  const unavailable = !tripId || locked || !!error || !snapshot || waiting || busy || !!pending || !!notice;
  const budget = draft?.value ?? (waiting ? confirmed!.value : snapshot?.budgetGbp);
  function begin() {
    if (unavailable || !snapshot || draftRef.current) return;
    const next = { value: snapshot.budgetGbp ?? 0, original: snapshot.budgetGbp, revision: snapshot.revision };
    draftRef.current = next; setDraft(next);
  }
  function pointerDown(event: PointerEvent<HTMLInputElement>) {
    begin();
    // Keep the release event even when a drag ends outside the slider.
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Synthetic or unsupported pointer. */ }
  }
  function change(value: number) {
    if (!Number.isFinite(value) || unavailable || !snapshot) return;
    const base = draftRef.current ?? { value: snapshot.budgetGbp ?? 0, original: snapshot.budgetGbp, revision: snapshot.revision };
    const next = { ...base, value };
    draftRef.current = next; setDraft(next);
  }
  async function send(request: Draft) {
    if (!tripId || inFlight.current || lockedRef.current || !mounted.current) return;
    const currentGeneration = generation.current;
    inFlight.current = true; pendingRef.current = request; setPending(request); setBusy(true); setNotice(null);
    try {
      await update({ tripId, patch: { budgetGbp: request.value }, expectedBudgetRevision: request.revision });
      if (!mounted.current || generation.current !== currentGeneration) return;
      setConfirmed({ value: request.value, minimumRevision: request.revision + 1 });
      draftRef.current = null; pendingRef.current = null; setDraft(null); setPending(null);
    } catch (failure) {
      if (!mounted.current || generation.current !== currentGeneration) return;
      if (failure instanceof HubConflictError) { pendingRef.current = null; setPending(null); setNotice("conflict"); }
      else setNotice("uncertain");
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }
  function commit() {
    const request = draftRef.current;
    if (!request || unavailable || inFlight.current) return;
    if (request.value === request.original) { draftRef.current = null; setDraft(null); return; }
    void send(request);
  }
  function toggle(value: number) { if (unavailable || inFlight.current) return; change(value); const request = draftRef.current; if (request && request.value !== request.original) void send(request); }
  function cancel() { if (!inFlight.current && !pendingRef.current) { draftRef.current = null; setDraft(null); } }
  function retry() { if (pendingRef.current && !inFlight.current) void send(pendingRef.current); }
  function useLatest() { draftRef.current = null; pendingRef.current = null; setDraft(null); setPending(null); setNotice(null); }
  function applyDraft() {
    const request = draftRef.current;
    if (!request || !snapshot || snapshot.revision <= request.revision || inFlight.current || lockedRef.current) return;
    const next = { ...request, original: snapshot.budgetGbp, revision: snapshot.revision };
    draftRef.current = next; setDraft(next); setNotice(null);
    if (next.value === next.original) { draftRef.current = null; setDraft(null); return; }
    void send(next);
  }
  return { snapshot, error, budget, draft, pending, notice, busy, locked, waiting, unavailable, begin, pointerDown, change, commit, cancel, toggle, retry, useLatest, applyDraft };
}
