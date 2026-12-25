"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useHubMutation, useHubQuery } from "@/lib/hub-react";
import { HUB_SESSION_EVENT, HUB_SESSION_STORAGE_KEY } from "@/lib/hub-session-events";

/** A prepared run can be fenced safely; a provider-started run requires review. */
export function PlaceEnrichmentStatus({ tripId }: { tripId: Id<"trips"> }) {
  const { data, error } = useHubQuery(api.trips.getPlaceEnrichmentState, { tripId });
  const clear = useHubMutation(api.trips.clearPreparedPlaceEnrichment);
  const [busy, setBusy] = useState(false), [locked, setLocked] = useState(false);
  const [notice, setNotice] = useState<{ runId: Id<"placeEnrichmentRuns">; text: string } | null>(null);
  const mounted = useRef(false), generation = useRef(0), lockedRef = useRef(false), inFlight = useRef(false);
  useEffect(() => {
    mounted.current = true;
    function changeSession(authenticated: boolean | undefined) {
      if (authenticated === false) { generation.current++; lockedRef.current = true; setLocked(true); setNotice(null); }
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
      // Invalidate every response started by the previous mount or trip.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      window.removeEventListener(HUB_SESSION_EVENT, local); window.removeEventListener("storage", storage);
    };
  }, [tripId]);
  async function recover(runId: Id<"placeEnrichmentRuns">) {
    if (inFlight.current || lockedRef.current || !mounted.current) return;
    const currentGeneration = generation.current;
    inFlight.current = true; setBusy(true); setNotice(null);
    try {
      const cleared = await clear({ tripId, expectedRunId: runId });
      if (!mounted.current || generation.current !== currentGeneration) return;
      setNotice({ runId, text: cleared ? "Preparation cleared. Review the trip before trying again." : "The run changed. Review its current status before trying again." });
    } catch {
      if (mounted.current && generation.current === currentGeneration) setNotice({ runId, text: "Could not confirm the change. Review the current status before trying again." });
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }
  if (locked || error || data === undefined || (data === null && !notice)) return null;
  return <div role="status" className="text-[11px] text-amber">
    {data?.phase === "prepared" && <>Preparing place details. If this remains stuck, you can clear the preparation; this stops the current attempt. <button type="button" className="underline" disabled={busy} onClick={() => void recover(data.runId)}>Clear preparation</button></>}
    {data?.phase === "provider_started" && <>Place details are being fetched. If this remains stuck, review provider activity before trying again; the outcome may be uncertain.</>}
    {notice && (!data || data.runId === notice.runId) && <span className="ml-1">{notice.text}</span>}
  </div>;
}
