"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useHubMutation, useHubQuery } from "@/lib/hub-react";
import { HUB_SESSION_EVENT, HUB_SESSION_STORAGE_KEY } from "@/lib/hub-session-events";
import { clearLegAdd, readLegAdd, writeLegAdd, type LegAddRequest } from "@/lib/travel/leg-add-journal";

type Input = Omit<LegAddRequest, "tripId" | "operationId">;
/** Persist an exact add before dispatch. A retry never changes its identity or payload. */
export function useAddTripLeg(tripId: Id<"trips">, slot: "editor" | "journey") {
  const { data: session, error: sessionError } = useHubQuery(api.trips.getBudget, { tripId });
  const add = useHubMutation(api.tripExtras.addLeg);
  const cancel = useHubMutation(api.tripExtras.cancelLegAdd);
  const [pending, setPending] = useState<LegAddRequest | null>(null), [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false), [locked, setLocked] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const pendingRef = useRef<LegAddRequest | null>(null), mounted = useRef(false), lockedRef = useRef(false), inFlight = useRef(false), generation = useRef(0);
  useEffect(() => {
    mounted.current = true;
    try {
      const saved = readLegAdd(window.sessionStorage, tripId, slot);
      pendingRef.current = saved;
      // Restore the write-ahead record before enabling any new stop.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPending(saved); setNotice(saved ? "A previous stop could not be confirmed. Retry the same request or review the trip." : null); setReady(true);
    } catch { setNotice("Saved stop recovery could not be read. New stops are disabled."); setReady(false); }
    function changeSession(authenticated: boolean | undefined) {
      if (authenticated === false) { generation.current++; lockedRef.current = true; setLocked(true); }
      else if (authenticated === true) { lockedRef.current = false; setLocked(false); }
    }
    const local = (event: Event) => changeSession((event as CustomEvent<{ authenticated?: boolean }>).detail?.authenticated);
    const storage = (event: StorageEvent) => {
      if (event.key !== HUB_SESSION_STORAGE_KEY || !event.newValue) return;
      try { changeSession(JSON.parse(event.newValue).authenticated); } catch { /* Ignore malformed notifications. */ }
    };
    window.addEventListener(HUB_SESSION_EVENT, local); window.addEventListener("storage", storage);
    return () => {
      mounted.current = false;
      // Fence responses from an earlier mount or trip.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      window.removeEventListener(HUB_SESSION_EVENT, local); window.removeEventListener("storage", storage);
    };
  }, [tripId, slot]);
  async function send(request: LegAddRequest): Promise<boolean> {
    if (!mounted.current || lockedRef.current || inFlight.current || request.tripId !== tripId) return false;
    const currentGeneration = generation.current;
    inFlight.current = true; setBusy(true); setNotice(null);
    try {
      await add(request);
      if (!mounted.current || generation.current !== currentGeneration) return false;
      clearLegAdd(window.sessionStorage, tripId, slot, request);
      pendingRef.current = null; setPending(null); return true;
    } catch {
      if (mounted.current && generation.current === currentGeneration) setNotice("The stop could not be confirmed. Retry the same request or review the trip.");
      return false;
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }
  async function start(input: Input): Promise<boolean> {
    if (!ready || !session || sessionError || locked || lockedRef.current || inFlight.current || pendingRef.current) return false;
    const request: LegAddRequest = { ...input, tripId, operationId: crypto.randomUUID() };
    try { writeLegAdd(window.sessionStorage, tripId, slot, request); }
    catch { setNotice("Stop recovery could not be saved. No stop was sent."); return false; }
    pendingRef.current = request; setPending(request);
    return await send(request);
  }
  async function retry(): Promise<boolean> {
    if (!ready || !session || sessionError || locked || !pendingRef.current) return false;
    return await send(pendingRef.current);
  }
  async function stopRetrying(): Promise<void> {
    const request = pendingRef.current;
    if (!ready || !session || sessionError || locked || lockedRef.current || !request || inFlight.current || !mounted.current) return;
    const currentGeneration = generation.current;
    inFlight.current = true; setBusy(true); setNotice(null);
    try {
      const result = await cancel(request);
      if (!mounted.current || generation.current !== currentGeneration) return;
      clearLegAdd(window.sessionStorage, tripId, slot, request);
      pendingRef.current = null; setPending(null);
      setNotice(result.status === "added" ? "This request was already processed. Review the trip." : "The pending stop request was cancelled.");
    } catch {
      if (mounted.current && generation.current === currentGeneration) setNotice("The request could not be checked. Retry or check again before adding another stop.");
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }
  return { start, retry, stopRetrying, pending: locked ? null : pending, busy, ready: ready && !!session && !sessionError && !locked, notice: locked ? null : notice };
}
