"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Globe2, Maximize2 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useHubQuery } from "@/lib/hub-react";
import { HUB_SESSION_EVENT, HUB_SESSION_STORAGE_KEY } from "@/lib/hub-session-events";
import { BudgetControl, nightsBetween } from "@/components/travel/budget-control";

export function TripPanel({ tripId }: { tripId: Id<"trips"> | null }) {
  const args = tripId ? { tripId } : "skip";
  const { data: full, error: fullError } = useHubQuery(api.trips.getFull, args);
  const { data: stays, error: staysError } = useHubQuery(api.tripExtras.listStays, args);
  const { data: flights, error: flightsError } = useHubQuery(api.tripExtras.listFlights, args);
  const [locked, setLocked] = useState(false);
  useEffect(() => {
    const changeSession = (authenticated: boolean | undefined) => {
      if (authenticated === false) setLocked(true); else if (authenticated === true) setLocked(false);
    };
    const local = (event: Event) => changeSession((event as CustomEvent<{ authenticated?: boolean }>).detail?.authenticated);
    const storage = (event: StorageEvent) => {
      if (event.key !== HUB_SESSION_STORAGE_KEY || !event.newValue) return;
      try { changeSession(JSON.parse(event.newValue).authenticated); } catch { /* Ignore malformed notifications. */ }
    };
    window.addEventListener(HUB_SESSION_EVENT, local); window.addEventListener("storage", storage);
    return () => { window.removeEventListener(HUB_SESSION_EVENT, local); window.removeEventListener("storage", storage); };
  }, []);
  const error = fullError || staysError || flightsError;
  const trip = full?.trip;
  const ready = !!tripId && !locked && !error && !!trip && stays !== undefined && flights !== undefined;
  const nights = nightsBetween(trip?.startDate, trip?.endDate);
  const total = ready
    ? full!.items.reduce((sum, item) => sum + (item.priceGbp ?? 0), 0) +
      stays!.reduce((sum, stay) => sum + (stay.priceGbp ?? 0) * (nightsBetween(stay.checkIn, stay.checkOut) || nights || 1), 0) +
      flights!.reduce((sum, flight) => sum + (flight.priceGbp ?? 0), 0)
    : undefined;
  const status = locked || error === "Vault sign-in required." ? "Vault sign-in required." : error ? "Trip summary could not be loaded." :
    tripId && full === null ? "Trip unavailable." : tripId && !ready ? "Loading trip summary…" : null;

  return (
    <div className="space-y-3">
      {status && <p role={error && error !== "Vault sign-in required." ? "alert" : "status"} className="text-[12px] text-paper-faint">{status}</p>}
      {ready && trip && total !== undefined && <BudgetControl key={trip._id} tripId={trip._id} total={total} subLabel={nights ? `${nights} nights` : undefined} />}
      <div className="rounded-xl border border-rule-soft/50 bg-ink-2/30 p-5 text-center space-y-3">
        <Globe2 className="mx-auto h-6 w-6 text-brass/70" />
        <div className="space-y-1">
          <p className="text-sm font-display text-paper">Expanded Trip Planner</p>
          <p className="text-[12px] text-paper-faint mx-auto max-w-sm">Full-screen overview, map, itinerary, to-dos &amp; notes for the selected trip.</p>
        </div>
        {ready && tripId ? (
          <Link href={`/travel/${tripId}`} className="mx-auto flex w-fit items-center gap-1.5 rounded-lg border border-brass/40 bg-brass/10 px-3 py-1.5 text-[12px] font-mono uppercase tracking-[0.14em] text-brass hover:bg-brass/20 transition-colors">
            <Maximize2 className="h-3.5 w-3.5" /> Open
          </Link>
        ) : (
          <button type="button" disabled className="mx-auto flex items-center gap-1.5 rounded-lg border border-rule-soft/40 bg-ink-2/40 px-3 py-1.5 text-[12px] font-mono uppercase tracking-[0.14em] text-paper-faint opacity-50 cursor-not-allowed">
            <Maximize2 className="h-3.5 w-3.5" /> {tripId ? "Trip unavailable" : "Select a trip first"}
          </button>
        )}
      </div>
    </div>
  );
}
