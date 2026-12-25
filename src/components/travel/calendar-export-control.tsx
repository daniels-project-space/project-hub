"use client";

import { useRef, useState } from "react";
import { CalendarPlus } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useHubMutation } from "@/lib/hub-react";

export function CalendarExportControl({ tripId, hasItems }: { tripId: Id<"trips"> | null; hasItems: boolean }) {
  const save = useHubMutation(api.trips.saveToCalendar);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tripId: Id<"trips">; text: string } | null>(null);

  async function submit() {
    if (!tripId || !hasItems || inFlight.current) return;
    const selected = tripId;
    inFlight.current = true; setBusy(true);
    try {
      const result = await save({ tripId: selected });
      const parts = [`Added ${result.inserted} to calendar`, `${result.alreadyExported} already exported`];
      if (result.removed) parts.push(`${result.removed} previously deleted`);
      if (result.needsReview) parts.push(`${result.needsReview} item(s) need calendar review`);
      if (result.undated) parts.push(`${result.undated} undated item(s) skipped`);
      setNotice({ tripId: selected, text: parts.join(" · ") });
    } catch {
      setNotice({ tripId: selected, text: "Export could not be confirmed. Review the calendar before trying again." });
    } finally { inFlight.current = false; setBusy(false); }
  }

  return <>
    {notice?.tripId === tripId && <span role="status" className="text-[11px] text-paper-dim">{notice.text}</span>}
    <button type="button" onClick={submit} disabled={!tripId || !hasItems || busy} className="flex items-center gap-1.5 rounded-lg border border-rule-soft/50 bg-ink-2/40 px-2.5 py-1.5 text-[11px] font-mono uppercase tracking-[0.14em] text-paper-faint hover:text-paper hover:border-brass/50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
      <CalendarPlus className="h-3.5 w-3.5" /> Save → Calendar
    </button>
  </>;
}
