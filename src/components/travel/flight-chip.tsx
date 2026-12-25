"use client";

/** User-initiated flight lookup through the authenticated Hub transport. */

import { useEffect, useRef, useState } from "react";
import { Plane, Loader2 } from "lucide-react";
import { useHubAction, useHubQuery } from "@/lib/hub-react";
import { HUB_SESSION_EVENT, HUB_SESSION_STORAGE_KEY } from "@/lib/hub-session-events";
import { api } from "../../../convex/_generated/api";

type FlightEndpoint = {
  airport?: string;
  scheduled?: string;
  actual?: string;
  terminal?: string;
};
type FlightResult =
  | { available: false; reason: string }
  | {
      available: true;
      flightNo: string;
      status: string;
      departure: FlightEndpoint;
      arrival: FlightEndpoint;
    };

export function FlightChip() {
  const flightStatus = useHubAction(api.travelActions.flightStatus);
  const { data: sessionData, error: sessionError } = useHubQuery(api.trips.list);
  const [flightNo, setFlightNo] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<FlightResult | null>(null);
  const [locked, setLocked] = useState(false);
  const mounted = useRef(false), inFlight = useRef(false), generation = useRef(0);
  useEffect(() => {
    mounted.current = true;
    function changeSession(authenticated: boolean | undefined) {
      if (authenticated === false) { generation.current++; setLocked(true); setFlightNo(""); setResult(null); }
      else if (authenticated === true) setLocked(false);
    }
    const local = (event: Event) => changeSession((event as CustomEvent<{ authenticated?: boolean }>).detail?.authenticated);
    const storage = (event: StorageEvent) => {
      if (event.key !== HUB_SESSION_STORAGE_KEY || !event.newValue) return;
      try { changeSession(JSON.parse(event.newValue).authenticated); } catch { /* Ignore malformed notifications. */ }
    };
    window.addEventListener(HUB_SESSION_EVENT, local); window.addEventListener("storage", storage);
    return () => {
      mounted.current = false;
      // Fence the current request when this component unmounts.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      window.removeEventListener(HUB_SESSION_EVENT, local); window.removeEventListener("storage", storage);
    };
  }, []);
  useEffect(() => {
    if (sessionError !== "Vault sign-in required.") return;
    generation.current++;
    // A server-side session rejection also clears private state without a local logout event.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFlightNo(""); setResult(null);
  }, [sessionError]);
  const unavailable = locked || !!sessionError || sessionData === undefined;

  const lookup = async () => {
    const fn = flightNo.trim();
    if (!fn || unavailable || inFlight.current) return;
    const currentGeneration = generation.current;
    inFlight.current = true; setLoading(true); setResult(null);
    try {
      const r = (await flightStatus({ flightNo: fn })) as FlightResult;
      if (mounted.current && generation.current === currentGeneration) setResult(r);
    } catch {
      if (mounted.current && generation.current === currentGeneration) setResult({ available: false, reason: "The lookup could not be confirmed. Check before trying again." });
    } finally {
      inFlight.current = false;
      if (mounted.current) setLoading(false);
    }
  };

  if (locked || sessionError === "Vault sign-in required.") return <p role="status" className="text-[11px] text-paper-faint">Vault sign-in required.</p>;
  if (sessionError) return <p role="alert" className="text-[11px] text-paper-faint">Flight lookup is unavailable.</p>;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        <div className="flex items-center gap-1.5 flex-1 min-w-0 rounded-lg border border-rule-soft/50 bg-ink-2/40 px-2.5 py-1.5">
          <Plane className="h-3.5 w-3.5 shrink-0 text-brass/80" />
          <input
            type="text"
            disabled={unavailable}
            value={flightNo}
            onChange={(e) => { generation.current++; setResult(null); setFlightNo(e.target.value.toUpperCase()); }}
            onKeyDown={(e) => e.key === "Enter" && lookup()}
            placeholder="Flight no (e.g. BA432)"
            className="flex-1 min-w-0 bg-transparent outline-none text-sm text-paper placeholder:text-paper-faint"
          />
        </div>
        <button
          type="button"
          onClick={lookup}
          disabled={unavailable || loading || !flightNo.trim()}
          className="shrink-0 rounded-lg border border-rule-soft/50 bg-ink-2/40 px-2.5 py-1.5 text-[11px] font-mono uppercase tracking-[0.14em] text-paper-faint hover:text-paper hover:border-brass/50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Check"}
        </button>
      </div>

      {result && !result.available && (
        <p className="text-[11px] text-paper-faint">
          {/^AeroDataBox API key not configured$/.test(result.reason)
            ? "Flight status disabled — add AeroDataBox key to enable."
            : result.reason}
        </p>
      )}

      {result && result.available && (
        <div className="rounded-lg border border-rule-soft/50 bg-ink-2/40 px-2.5 py-2 text-[11px] text-paper space-y-0.5">
          <p className="font-mono text-brass/85">
            {result.flightNo} · {result.status}
          </p>
          <p className="text-paper-faint">
            {result.departure.airport ?? "—"}
            {result.departure.scheduled ? ` ${result.departure.scheduled}` : ""} →{" "}
            {result.arrival.airport ?? "—"}
            {result.arrival.scheduled ? ` ${result.arrival.scheduled}` : ""}
          </p>
        </div>
      )}
    </div>
  );
}

export default FlightChip;
