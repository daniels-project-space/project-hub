import type { Id } from "../../convex/_generated/dataModel";
export type BudgetDraft = { value: number; revision: number; original: number | null };
export type BudgetJournal = {
  version: 1; tripId: Id<"trips">; draft: BudgetDraft | null; pending: BudgetDraft | null;
  notice: "conflict" | "uncertain" | null;
};
const prefix = "project-hub:trip-budget:v1:";
export const BUDGET_JOURNAL_EVENT = "project-hub:trip-budget-journal";
export class BudgetJournalChanged extends Error {}
export const budgetJournalKey = (tripId: Id<"trips">) => prefix + tripId;
export const emptyBudgetJournal = (tripId: Id<"trips">): BudgetJournal => ({ version: 1, tripId, draft: null, pending: null, notice: null });
function isDraft(value: unknown): value is BudgetDraft {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).sort().join() === "original,revision,value" && typeof item.value === "number" && Number.isFinite(item.value) &&
    typeof item.revision === "number" && Number.isSafeInteger(item.revision) && item.revision >= 0 &&
    (item.original === null || (typeof item.original === "number" && Number.isFinite(item.original)));
}
function validate(value: unknown, tripId: Id<"trips">): BudgetJournal {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid saved budget.");
  const item = value as Record<string, unknown>;
  if (Object.keys(item).sort().join() !== "draft,notice,pending,tripId,version" || item.version !== 1 || item.tripId !== tripId ||
      (item.draft !== null && !isDraft(item.draft)) || (item.pending !== null && !isDraft(item.pending)) ||
      (item.notice !== null && item.notice !== "conflict" && item.notice !== "uncertain")) throw new Error("Invalid saved budget.");
  if (item.pending !== null) {
    const pending = item.pending as BudgetDraft, draft = item.draft as BudgetDraft | null;
    if (!draft || pending.value !== draft.value || pending.revision !== draft.revision || pending.original !== draft.original) throw new Error("Invalid saved budget operation.");
  }
  if ((item.notice === "conflict" && (!item.draft || item.pending)) || (item.notice === "uncertain" && !item.pending)) throw new Error("Invalid saved budget status.");
  return value as BudgetJournal;
}
export function readBudgetJournal(storage: Storage, tripId: Id<"trips">): { raw: string | null; journal: BudgetJournal } {
  const raw = storage.getItem(budgetJournalKey(tripId));
  return { raw, journal: raw === null ? emptyBudgetJournal(tripId) : validate(JSON.parse(raw), tripId) };
}
/** Synchronous compare-and-write avoids replacing another mounted editor's record. */
export function writeBudgetJournal(storage: Storage, tripId: Id<"trips">, expectedRaw: string | null, journal: BudgetJournal): string {
  const key = budgetJournalKey(tripId);
  if (storage.getItem(key) !== expectedRaw) throw new BudgetJournalChanged("Budget recovery changed elsewhere.");
  const encoded = JSON.stringify(validate(journal, tripId));
  storage.setItem(key, encoded);
  if (storage.getItem(key) !== encoded) throw new Error("Budget recovery could not be saved.");
  return encoded;
}
