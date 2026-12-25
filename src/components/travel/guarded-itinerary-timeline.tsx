"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useHubMutation, useHubQuery } from "@/lib/hub-react";
import { HubConflictError } from "@/lib/hub-realtime-client";
import { HUB_SESSION_EVENT, HUB_SESSION_STORAGE_KEY } from "@/lib/hub-session-events";
import { ItineraryTimeline, type TimelineProps } from "./itinerary-timeline";

type Request = { dayId: Id<"tripDays">; orderedItemIds: Id<"tripItems">[]; expectedOrderedItemIds: Id<"tripItems">[] };
type Notice = "uncertain" | "conflict" | null;

/** All UI reorder entry points use the same guarded call and recovery behavior. */
export function GuardedItineraryTimeline({ tripId, ...props }: { tripId: Id<"trips"> } & Omit<TimelineProps, "onReorder" | "reorderDisabled">) {
  const { data: sessionData, error } = useHubQuery(api.trips.getBudget, { tripId });
  const reorder = useHubMutation(api.trips.reorderItems);
  const [pending, setPending] = useState<Request | null>(null);
  const [confirmed, setConfirmed] = useState<Request | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false), [locked, setLocked] = useState(false);
  const pendingRef = useRef<Request | null>(null), inFlight = useRef(false), mounted = useRef(false), lockedRef = useRef(false), generation = useRef(0);
  useEffect(() => {
    mounted.current = true;
    function changeSession(authenticated: boolean | undefined) {
      if (authenticated === false) { generation.current++; lockedRef.current = true; setLocked(true); if (pendingRef.current) setNotice("uncertain"); }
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
      // Fence the current request on unmount or trip change.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      window.removeEventListener(HUB_SESSION_EVENT, local); window.removeEventListener("storage", storage);
    };
  }, [tripId]);
  const currentOrder = confirmed ? props.items.filter(item => item.dayId === confirmed.dayId).map(item => item._id) : [];
  const confirmedVisible = !!confirmed && currentOrder.length === confirmed.orderedItemIds.length && currentOrder.every((id, i) => id === confirmed.orderedItemIds[i]);
  useEffect(() => {
    // The subscription has caught up with the confirmed mutation.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (confirmedVisible) setConfirmed(null);
  }, [confirmedVisible]);
  async function send(request: Request) {
    if (inFlight.current || lockedRef.current || !mounted.current) return;
    const currentGeneration = generation.current;
    inFlight.current = true; pendingRef.current = request; setPending(request); setBusy(true); setNotice(null);
    try {
      await reorder(request);
      if (!mounted.current || generation.current !== currentGeneration) return;
      pendingRef.current = null; setPending(null); setConfirmed(request);
    } catch (failure) {
      if (!mounted.current || generation.current !== currentGeneration) return;
      if (failure instanceof HubConflictError) { pendingRef.current = null; setPending(null); setNotice("conflict"); }
      else setNotice("uncertain");
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }
  const unavailable = locked || !!error || !sessionData || busy || !!pending || !!notice || (!!confirmed && !confirmedVisible);
  if (locked || error === "Vault sign-in required.") return <p role="status" className="text-[12px] text-paper-faint">Vault sign-in required.</p>;
  if (error) return <p role="alert" className="text-[12px] text-amber">Itinerary could not be loaded.</p>;
  if (sessionData === null) return <p role="status" className="text-[12px] text-paper-faint">Trip unavailable.</p>;
  if (sessionData === undefined) return <p role="status" className="text-[12px] text-paper-faint">Loading itinerary…</p>;
  return <>
    <ItineraryTimeline {...props} reorderDisabled={unavailable} onReorder={(dayId, orderedItemIds, expectedOrderedItemIds) => {
      if (!unavailable && !inFlight.current) void send({ dayId, orderedItemIds, expectedOrderedItemIds });
    }} />
    {notice === "uncertain" && pending && <p role="alert" className="text-[11px] text-amber">The itinerary order could not be confirmed. <button type="button" className="underline" disabled={busy} onClick={() => void send(pending)}>Retry the same reorder</button></p>}
    {notice === "conflict" && <p role="alert" className="text-[11px] text-amber">The itinerary changed elsewhere. Review the current order before trying again. <button type="button" className="underline" onClick={() => setNotice(null)}>Dismiss</button></p>}
    {confirmed && !confirmedVisible && <p role="status" className="text-[11px] text-paper-faint">Updating itinerary… <button type="button" className="underline" onClick={() => setConfirmed(null)}>Review current order</button></p>}
  </>;
}
