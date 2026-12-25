"use client";

/**
 * BudgetControl — shared budget toggle used across all travel modes (Planner /
 * Find / Trip). One per-trip budget (`trip.budgetGbp`); toggling off sets it to
 * 0 (no constraint). Always shows the TOTAL cost for the selected time period
 * (passed in by the caller, since each mode totals different things), and when
 * the budget is on, a progress bar + over-budget warning against it.
 *
 * Recommendations respect the budget elsewhere: planTrip hard-caps the itinerary
 * total; Find passes it as a max-price filter to the hotel/flight search.
 */

import { type CSSProperties } from "react";
import type { Id } from "../../../convex/_generated/dataModel";
import { useTripBudget } from "./use-trip-budget";
import { Wallet } from "lucide-react";

// Budget slider range — total cap (GBP) used as the search ceiling in every mode.
const BUDGET_MIN = 50;
const BUDGET_MAX = 6000;
const BUDGET_STEP = 50;

// Custom range styling: a thin rounded track that fills (accent) up to a big
// accent thumb. The fill reads `--pct` (set inline) so it tracks the value live.
const SLIDER_CSS = `
.budget-slider{-webkit-appearance:none;appearance:none;width:100%;height:20px;background:transparent;cursor:pointer;}
.budget-slider:focus{outline:none;}
.budget-slider::-webkit-slider-runnable-track{height:8px;border-radius:9999px;background:linear-gradient(to right,var(--color-brass) var(--pct,0%),rgba(245,239,227,0.12) var(--pct,0%));}
.budget-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:20px;height:20px;margin-top:-6px;border-radius:9999px;background:var(--color-brass);border:2px solid #0d1018;box-shadow:0 0 0 4px color-mix(in srgb,var(--color-brass) 30%,transparent),0 2px 6px rgba(0,0,0,.55);transition:transform .12s ease;}
.budget-slider::-webkit-slider-thumb:hover{transform:scale(1.12);}
.budget-slider:active::-webkit-slider-thumb{transform:scale(1.2);}
.budget-slider::-moz-range-track{height:8px;border-radius:9999px;background:rgba(245,239,227,0.12);}
.budget-slider::-moz-range-progress{height:8px;border-radius:9999px;background:var(--color-brass);}
.budget-slider::-moz-range-thumb{width:20px;height:20px;border:2px solid #0d1018;border-radius:9999px;background:var(--color-brass);box-shadow:0 0 0 4px color-mix(in srgb,var(--color-brass) 30%,transparent),0 2px 6px rgba(0,0,0,.55);}
`;

const gbp = (n: number) =>
  new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency: "GBP",
    maximumFractionDigits: 0,
  }).format(Number.isFinite(n) ? n : 0);

/** Whole nights between two ISO dates (checkout − checkin); 0 if invalid. */
export function nightsBetween(start?: string, end?: string): number {
  if (!start || !end) return 0;
  const s = Date.parse(`${start}T00:00:00Z`);
  const e = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return 0;
  return Math.round((e - s) / 86_400_000);
}

export function BudgetStatus({ editor }: { editor: ReturnType<typeof useTripBudget> }) {
  if (editor.locked || editor.error === "Vault sign-in required.") return <p role="status" className="text-[11px] text-paper-faint">Vault sign-in required.</p>;
  if (editor.error) return <p role="alert" className="text-[11px] text-amber">Budget could not be loaded.</p>;
  if (editor.snapshot === null) return <p role="status" className="text-[11px] text-paper-faint">Trip unavailable.</p>;
  if (editor.storageProblem === "changed") return <p role="alert" className="text-[11px] text-amber">Another budget control changed the saved recovery record. Your current draft stays here until you choose. <button type="button" className="underline" disabled={editor.busy} onClick={editor.restoreSaved}>Replace this draft with the saved one</button></p>;
  if (editor.storageProblem) return <p role="alert" className="text-[11px] text-amber">Budget recovery storage is unavailable or invalid. Changes are paused. <button type="button" className="underline" disabled={editor.busy} onClick={editor.retryStorage}>Retry storage</button></p>;
  if (editor.notice === "uncertain") return <p role="alert" className="text-[11px] text-amber">Budget change could not be confirmed. <button type="button" className="underline" disabled={editor.busy} onClick={editor.retry}>Retry the same change</button></p>;
  if (editor.notice === "conflict") return <p role="alert" className="text-[11px] text-amber">Budget changed elsewhere. Latest: {gbp(editor.snapshot?.budgetGbp ?? 0)}. <button type="button" className="underline" onClick={editor.useLatest}>Use latest</button>{" · "}<button type="button" className="underline disabled:opacity-50" disabled={!editor.snapshot || !editor.draft || editor.snapshot.revision <= editor.draft.revision} onClick={editor.applyDraft}>Apply my draft</button></p>;
  if (editor.waiting) return <p role="status" className="text-[11px] text-paper-faint">Updating budget…</p>;
  return null;
}

export function BudgetControl({
  tripId,
  total,
  subLabel,
  defaultBudget = 1000,
}: {
  tripId: Id<"trips"> | null;
  /** Total cost for the selected period (caller-computed). */
  total: number;
  subLabel?: string;
  defaultBudget?: number;
}) {
  const editor = useTripBudget(tripId);
  const budgetGbp = editor.budget;
  const on = (budgetGbp ?? 0) > 0;
  const slider = Math.min(BUDGET_MAX, budgetGbp && budgetGbp > 0 ? budgetGbp : defaultBudget);
  const shown = on ? slider : 0;
  const over = on && shown > 0 && total > shown;
  const pct = on && shown > 0 ? Math.min(100, (total / shown) * 100) : 0;
  // Slider fill % (thumb position along the 50–6000 track).
  const sliderVal = Math.min(BUDGET_MAX, Math.max(BUDGET_MIN, slider));
  const fillPct = ((sliderVal - BUDGET_MIN) / (BUDGET_MAX - BUDGET_MIN)) * 100;

  if (editor.locked || editor.error) return <BudgetStatus editor={editor} />;

  return (
    <div className="space-y-1.5 rounded-lg border border-rule-soft/40 bg-ink-2/20 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="toggle budget"
          disabled={editor.unavailable}
          onClick={() => editor.toggle(on ? 0 : Math.min(BUDGET_MAX, defaultBudget))}
          className="flex items-center gap-1.5"
        >
          <span
            className={`relative h-4 w-7 rounded-full transition-colors ${
              on ? "bg-brass/70" : "border border-rule-soft/60 bg-ink-3/80"
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 h-3 w-3 rounded-full bg-paper transition-transform ${
                on ? "translate-x-3" : "translate-x-0"
              }`}
            />
          </span>
          <span className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-[0.16em] text-paper-faint">
            <Wallet className="h-3 w-3 text-brass/70" /> Budget
          </span>
        </button>

        {on && (
          <span className="text-[13px] font-semibold tabular-nums text-brass">
            {gbp(shown)}
            {shown >= BUDGET_MAX ? "+" : ""}
          </span>
        )}
      </div>

      {/* Draggable budget slider — the total cap searched in every mode. */}
      {on && (
        <>
          <style>{SLIDER_CSS}</style>
          <input
            type="range"
            min={BUDGET_MIN}
            max={BUDGET_MAX}
            step={BUDGET_STEP}
            value={sliderVal}
            aria-label="budget amount"
            disabled={editor.unavailable}
            onPointerDown={editor.pointerDown}
            onKeyDown={editor.begin}
            onChange={(e) => editor.change(Number(e.target.value))}
            onPointerUp={editor.commit}
            onPointerCancel={editor.cancel}
            onKeyUp={editor.commit}
            style={{ "--pct": `${fillPct}%` } as unknown as CSSProperties}
            className="budget-slider w-full"
          />
        </>
      )}

      <div className="flex items-center justify-between text-[11px]">
        <span className="text-paper-faint">
          Total{subLabel ? ` · ${subLabel}` : ""}
        </span>
        <span className={`tabular-nums ${over ? "text-rose-400" : "text-paper"}`}>
          {gbp(total)}
          {on ? ` / ${gbp(shown)}` : ""}
        </span>
      </div>

      {on && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-paper/[0.06]">
          <div
            className={`h-full rounded-full transition-[width] ${
              over ? "bg-rose-400" : "bg-brass/70"
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
      <BudgetStatus editor={editor} />
      {(editor.draft || editor.pending) && !editor.storageProblem && <p className="text-[10px] text-paper-faint">Unsaved budget changes are stored in this browser tab, including after sign-out.</p>}
      {over && (
        <p className="text-[10px] text-rose-400">
          Over budget by {gbp(total - shown)}
        </p>
      )}
    </div>
  );
}

export default BudgetControl;
