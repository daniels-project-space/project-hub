"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useHubMutation, useHubQuery } from "@/lib/hub-react";
import { clearPlannerOperation } from "@/lib/travel/planner-operation";

type DayPreview = { dayIndex?: number; date?: string; items?: { title?: string }[] };

export function PlannerRecovery({ onOpen }: { onOpen: (tripId: Id<"trips">) => void }) {
  const { data: drafts, error } = useHubQuery(api.trips.listNewPlannerDrafts);
  const recover = useHubMutation(api.trips.recoverNewPlannerDraft);
  const [busy, setBusy] = useState<Id<"plannerDrafts"> | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const generation = useRef(0);
  useEffect(() => { const lifetime = generation; lifetime.current++; return () => { lifetime.current++; }; }, []);

  if (error) return <p role="alert" className="text-[11px] text-amber-400">Saved plans could not be loaded.</p>;
  if (!drafts?.length) return null;

  const open = (tripId: Id<"trips">, operationId: string) => {
    try { clearPlannerOperation(window.sessionStorage, "new", operationId); } catch { /* The saved trip is still accessible. */ }
    onOpen(tripId);
  };
  const save = async (draftId: Id<"plannerDrafts">) => {
    if (busy) return;
    const current = generation.current;
    setBusy(draftId); setMessage(null);
    try {
      await recover({ draftId });
      if (current === generation.current) setMessage("Plan saved. Open it from the list when ready.");
    } catch {
      if (current === generation.current) setMessage("Saving could not be confirmed. Check this list before trying again.");
    } finally {
      if (current === generation.current) setBusy(null);
    }
  };

  return (
    <details className="rounded-lg border border-rule-soft/50 p-2 text-[12px] text-paper-dim">
      <summary className="cursor-pointer">Saved planner requests ({drafts.length})</summary>
      <p className="mt-1 text-paper-faint">Saving a plan starts a place lookup that may incur provider charges. Your current active trip stays selected.</p>
      {message && <p role="status" className="mt-1 text-amber-400">{message}</p>}
      <ul className="mt-2 space-y-2">
        {drafts.map(draft => {
          const days = Array.isArray(draft.days) ? draft.days as DayPreview[] : [];
          const recoverable = draft.state === "ready" || draft.state === "conflict";
          return <li key={draft._id} className="rounded border border-rule-soft/40 p-2">
            <p className="font-medium">{draft.newTrip?.title ?? "Planner request"} <span className="text-paper-faint">— {draft.state}</span></p>
            {draft.state === "pending" && <p className="text-paper-faint">The request is unresolved. Review it before starting another.</p>}
            {days.map((day, index) => <p key={index} className="text-paper-faint">Day {typeof day?.dayIndex === "number" ? day.dayIndex + 1 : index + 1}{day?.date ? ` · ${day.date}` : ""}: {Array.isArray(day?.items) ? day.items.map(item => typeof item?.title === "string" ? item.title : "").filter(Boolean).join(", ") : ""}</p>)}
            {recoverable && <button type="button" disabled={!!busy} onClick={() => void save(draft._id)} className="mt-1 text-brass disabled:opacity-50">{busy === draft._id ? "Saving…" : "Save as separate trip"}</button>}
            {draft.state === "applied" && draft.tripId && <button type="button" onClick={() => open(draft.tripId!, draft.operationId)} className="mt-1 text-brass">Open saved trip</button>}
          </li>;
        })}
      </ul>
    </details>
  );
}
