import { expect, it } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { BudgetJournalChanged, emptyBudgetJournal, readBudgetJournal, writeBudgetJournal } from "./trip-budget-journal";
const trip = "fixture-trip" as Id<"trips">;
function storage() {
  const map = new Map<string, string>();
  return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } } as Storage;
}
it("round trips an uncertain edit and refuses a different trip or invalid shape", () => {
  const store = storage(), draft = { value: 300, revision: 1, original: null };
  const record = { ...emptyBudgetJournal(trip), draft, pending: draft, notice: "uncertain" as const };
  const raw = writeBudgetJournal(store, trip, null, record);
  expect(readBudgetJournal(store, trip)).toEqual({ raw, journal: record });
  expect(() => writeBudgetJournal(store, "other" as Id<"trips">, null, record)).toThrow();
  expect(() => writeBudgetJournal(store, trip, raw, { ...record, pending: { ...draft, value: 400 } })).toThrow();
  expect(() => writeBudgetJournal(store, trip, raw, { ...record, notice: "conflict" })).toThrow();
});
it("does not replace another editor's recovery record", () => {
  const store = storage(), initial = readBudgetJournal(store, trip);
  const first = { ...initial.journal, draft: { value: 300, original: 100, revision: 0 } };
  writeBudgetJournal(store, trip, initial.raw, first);
  expect(() => writeBudgetJournal(store, trip, initial.raw, { ...first, draft: { value: 400, original: 100, revision: 0 } })).toThrow(BudgetJournalChanged);
  expect(readBudgetJournal(store, trip).journal.draft?.value).toBe(300);
});
it("detects silent storage failures before dispatch", () => {
  const store = { setItem: () => {}, getItem: () => null } as unknown as Storage;
  expect(() => writeBudgetJournal(store, trip, null, emptyBudgetJournal(trip))).toThrow();
});
