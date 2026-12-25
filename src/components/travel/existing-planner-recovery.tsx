"use client";

import { useEffect, useRef, useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useHubMutation, useHubQuery } from "@/lib/hub-react";
import { clearPlannerOperation, getPlannerOperation } from "@/lib/travel/planner-operation";

type ItemPreview = { title?: string; kind?: string; startTime?: string; endTime?: string; description?: string; priceGbp?: number; status?: string; address?: string; link?: string; rating?: number; tags?: string[] };
type DayPreview = { dayIndex?: number; date?: string; summary?: string; items?: ItemPreview[] };
function itemText(item: ItemPreview): string {
  return [item.title, item.kind, item.startTime, item.endTime, item.description, typeof item.priceGbp === "number" ? `£${item.priceGbp}` : undefined, item.status, item.address, item.link, typeof item.rating === "number" ? `Rating ${item.rating}` : undefined, Array.isArray(item.tags) ? item.tags.join(", ") : undefined].filter(Boolean).join(" · ");
}

function RestoreConfirmation({ review }: { review: NonNullable<FunctionReturnType<typeof api.trips.getPlannerRestoreReview>> }) {
  const restore = useHubMutation(api.trips.restoreReviewedPlannerSnapshot);
  const [checked, setChecked] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState<string | null>(null);
  const generation = useRef(0);
  useEffect(() => { const lifetime = generation; lifetime.current++; return () => { lifetime.current++; }; }, []);
  const slot = `restore:${review.draftId}`;
  const confirm = () => {
    if (!review.restoreOperationId) return;
    try { clearPlannerOperation(window.sessionStorage, slot, review.restoreOperationId); setMessage("Restoration confirmed."); }
    catch { setMessage("The itinerary was restored, but this tab could not clear its recovery record."); }
  };
  const run = async () => {
    if (!checked || busy) return;
    const current = generation.current;
    setBusy(true); setMessage(null);
    try {
      const operationId = getPlannerOperation(window.sessionStorage, slot, () => crypto.randomUUID());
      await restore({ draftId: review.draftId, expectedItineraryVersion: review.itineraryVersion, operationId });
      if (current === generation.current) {
        clearPlannerOperation(window.sessionStorage, slot, operationId);
        setMessage("The previous itinerary was restored.");
      }
    } catch {
      if (current === generation.current) setMessage("Restoration could not be confirmed. Review the current trip and saved request before trying again.");
    } finally { if (current === generation.current) setBusy(false); }
  };
  if (review.restoreOperationId) return <div><p>The previous itinerary was restored.</p><button type="button" className="text-brass" onClick={confirm}>Confirm restoration</button>{message && <p role="status">{message}</p>}</div>;
  const renderDays = (snapshot: typeof review.current | typeof review.saved) => snapshot.days.slice().sort((a, b) => a.dayIndex - b.dayIndex).map(day => <div key={day._id}><p>Day {day.dayIndex + 1}{day.date ? ` · ${day.date}` : ""}{day.summary ? ` · ${day.summary}` : ""}</p><ul>{snapshot.items.filter(item => item.dayId === day._id).slice().sort((a, b) => a.sortOrder - b.sortOrder).map(item => <li key={item._id}>{itemText(item)}</li>)}</ul></div>);
  return <div className="mt-2 space-y-2">
    <p className="font-medium">Current itinerary</p>{renderDays(review.current)}
    <p className="font-medium">Previous saved itinerary</p>{renderDays(review.saved)}
    <p>Restoring replaces the current itinerary items and their details. Existing calendar entries remain separate; edited or deleted events will not be overwritten or recreated.</p>
    <label className="flex gap-2"><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} />I reviewed both itineraries and want to restore the previous one.</label>
    <button type="button" className="text-brass disabled:opacity-50" disabled={!checked || busy} onClick={() => void run()}>{busy ? "Restoring…" : "Restore previous itinerary"}</button>
    {message && <p role="status" className="text-amber-400">{message}</p>}
  </div>;
}

function SavedItineraryRestore({ draftId }: { draftId: Id<"plannerDrafts"> }) {
  const [open, setOpen] = useState(false);
  const review = useHubQuery(api.trips.getPlannerRestoreReview, open ? { draftId } : "skip");
  return <div className="mt-2">
    <button type="button" className="text-brass" onClick={() => setOpen(value => !value)}>{open ? "Close previous itinerary" : "Review previous itinerary"}</button>
    {open && review.error && <p role="alert">This saved itinerary needs manual review before it can be restored.</p>}
    {open && review.data === null && <p role="status">The saved itinerary is unavailable.</p>}
    {open && review.data && <RestoreConfirmation key={`${review.data.draftId}:${review.data.itineraryVersion}:${review.data.restoreOperationId ?? "pending"}`} review={review.data} />}
  </div>;
}

function ReviewedPlan({ review }: { review: NonNullable<ReturnType<typeof useReview>["data"]> }) {
  const apply = useHubMutation(api.trips.applyReviewedPlannerDraft);
  const [checked, setChecked] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState<string | null>(null);
  const generation = useRef(0);
  useEffect(() => { const lifetime = generation; lifetime.current++; return () => { lifetime.current++; }; }, []);
  const clearOperation = () => {
    try { clearPlannerOperation(window.sessionStorage, `trip:${review.tripId}`, review.operationId); return true; }
    catch { setMessage("The trip is saved, but this tab could not clear its planner request."); return false; }
  };
  const save = async () => {
    if (!checked || busy) return;
    const current = generation.current;
    setBusy(true); setMessage(null);
    try {
      await apply({ draftId: review.draftId, expectedItineraryVersion: review.itineraryVersion });
      if (current === generation.current && clearOperation()) setMessage("The reviewed itinerary was saved.");
    } catch {
      if (current === generation.current) setMessage("The replacement could not be confirmed. Review the current trip and saved request before trying again.");
    } finally { if (current === generation.current) setBusy(false); }
  };
  const proposed = Array.isArray(review.proposedDays) ? review.proposedDays as DayPreview[] : [];
  if (review.state === "applied") return <div><p>This request was applied.</p><button type="button" className="text-brass" onClick={clearOperation}>Confirm saved request</button>{message && <p role="status">{message}</p>}<SavedItineraryRestore draftId={review.draftId} /></div>;
  return <div className="mt-2 space-y-2">
    <p className="font-medium">Current itinerary</p>
    {review.current.days.map(day => <div key={day._id}><p>Day {day.dayIndex + 1}{day.date ? ` · ${day.date}` : ""}{day.summary ? ` · ${day.summary}` : ""}</p><ul>{review.current.items.filter(item => item.dayId === day._id).map(item => <li key={item._id}>{itemText(item)}</li>)}</ul></div>)}
    {!review.current.items.length && <p>No current itinerary items.</p>}
    <p className="font-medium">Saved proposal</p>
    {proposed.map((day, index) => <div key={index}><p>Day {typeof day?.dayIndex === "number" ? day.dayIndex + 1 : index + 1}{day?.date ? ` · ${day.date}` : ""}{day?.summary ? ` · ${day.summary}` : ""}</p><ul>{Array.isArray(day?.items) && day.items.map((item, itemIndex) => <li key={itemIndex}>{itemText(item ?? {})}</li>)}</ul></div>)}
    <p>Applying replaces the current itinerary items and their details, including photos. Calendar entries already exported remain separate. A place lookup is scheduled and may incur provider charges.</p>
    <label className="flex gap-2"><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} />I reviewed both itineraries and want to replace the current one.</label>
    <button type="button" className="text-brass disabled:opacity-50" disabled={!checked || busy} onClick={() => void save()}>{busy ? "Applying…" : "Apply reviewed itinerary"}</button>
    {message && <p role="status" className="text-amber-400">{message}</p>}
  </div>;
}

function useReview(draftId: Id<"plannerDrafts"> | null) {
  return useHubQuery(api.trips.getPlannerReview, draftId ? { draftId } : "skip");
}

export function ExistingPlannerRecovery({ tripId }: { tripId: Id<"trips"> }) {
  const { data: drafts, error } = useHubQuery(api.trips.listPlannerDrafts, { tripId });
  const [selected, setSelected] = useState<Id<"plannerDrafts"> | null>(null);
  const review = useReview(selected);
  if (error) return <p role="alert" className="text-[11px] text-amber-400">Saved trip plans could not be loaded.</p>;
  if (!drafts?.length) return null;
  return <details className="rounded-lg border border-rule-soft/50 p-2 text-[12px] text-paper-dim">
    <summary className="cursor-pointer">Saved plans for this trip ({drafts.length})</summary>
    <ul className="mt-2 space-y-1">{drafts.map(draft => <li key={draft._id}>
      <span>{draft.state} </span>
      {draft.state === "pending" ? <span>— request unresolved; review before starting another.</span> : <button type="button" className="text-brass" onClick={() => setSelected(draft._id)}>Review request</button>}
    </li>)}</ul>
    {selected && review.error && <p role="alert">The saved request could not be loaded.</p>}
    {selected && review.data === null && <p role="status">The trip or saved request is no longer available.</p>}
    {selected && review.data && <ReviewedPlan key={`${review.data.draftId}:${review.data.itineraryVersion}:${review.data.state}`} review={review.data} />}
  </details>;
}
