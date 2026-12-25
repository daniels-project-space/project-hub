// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
const state = vi.hoisted(() => ({ trips: undefined as unknown, full: undefined as unknown, error: undefined as string | undefined, update: vi.fn(), action: vi.fn() }));
vi.mock("convex/react", () => ({ useMutation: () => vi.fn(), useAction: () => vi.fn() }));
vi.mock("@/lib/hub-react", () => ({ useHubQuery: (ref: Parameters<typeof getFunctionName>[0]) => ({ data: getFunctionName(ref) === "trips:list" ? state.trips : state.full, error: state.error }), useHubMutation: () => state.update, useHubAction: () => state.action }));
vi.mock("@/components/travel/trips-overview", () => ({ TripsOverview: () => <div>Fixture overview</div> }));
vi.mock("@/components/travel/find-mode", () => ({ FindMode: () => <div>Fixture find</div> }));
vi.mock("@/components/travel/trip-panel", () => ({ TripPanel: () => <div>Fixture summary</div> }));
vi.mock("@/components/travel/budget-control", () => ({ BudgetControl: () => <div>Fixture budget</div> }));
vi.mock("@/components/travel/place-enrichment-status", () => ({ PlaceEnrichmentStatus: () => null }));
vi.mock("@/components/travel/planner-recovery", () => ({ PlannerRecovery: () => null }));
vi.mock("@/components/travel/existing-planner-recovery", () => ({ ExistingPlannerRecovery: () => null }));
vi.mock("@/components/travel/calendar-export-control", () => ({ CalendarExportControl: () => null }));
vi.mock("@/components/travel/guarded-itinerary-timeline", () => ({ GuardedItineraryTimeline: () => null }));
vi.mock("@/components/travel/trip-map", () => ({ TripMap: () => null }));
vi.mock("@/components/travel/info-rail", () => ({ InfoRail: () => null }));
vi.mock("@/components/travel/flight-chip", () => ({ FlightChip: () => null }));
vi.mock("@/components/travel/packing-checklist", () => ({ PackingChecklist: () => null }));
import { TravelWidget } from "./travel-widget";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
async function mount() { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<TravelWidget />); }); return node; }
async function refresh() { await act(async () => root!.render(<TravelWidget />)); }
function click(node: HTMLElement, label: string) { const button = [...node.querySelectorAll("button")].find(x => x.textContent?.trim() === label); if (!button) throw Error(`Missing ${label}`); button.click(); }
beforeEach(() => { window.sessionStorage.clear(); const trip = { _id: "fixture-trip", title: "Synthetic private trip", createdAt: 1, active: true, mode: "trips", metadataRevision: 2 }; state.trips = [trip]; state.full = { trip, days: [], items: [] }; state.error = undefined; state.update.mockResolvedValue("fixture-trip"); state.action.mockResolvedValue({ enriched: 0 }); });
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.update.mockReset(); state.action.mockReset(); window.sessionStorage.clear(); document.body.innerHTML = ""; });
it("waits for the protected itinerary before displaying trip controls", async () => {
  state.full = undefined; const node = await mount(); expect(node.textContent).toContain("Loading trips"); expect(node.textContent).not.toContain("Synthetic private trip");
  state.full = { trip: (state.trips as unknown[])[0], days: [], items: [] }; await refresh(); expect(node.textContent).toContain("Synthetic private trip");
});
it("uses the observed revision and rolls back an unconfirmed mode choice", async () => {
  state.update.mockRejectedValue(new Error("conflict")); const node = await mount();
  await act(async () => { click(node, "Planner"); await Promise.resolve(); });
  expect(state.update).toHaveBeenCalledWith({ tripId: "fixture-trip", patch: { mode: "planner" }, expectedMetadataRevision: 2 });
  expect(node.textContent).toContain("Trip mode could not be confirmed"); expect(node.textContent).toContain("Fixture overview");
});
it("sends category edits against the observed revision", async () => {
  const trip = { ...(state.trips as Record<string, unknown>[])[0], mode: "planner", categories: ["nature"] }; state.trips = [trip]; state.full = { trip, days: [], items: [] };
  const node = await mount(); await act(async () => { click(node, "Restaurants"); await Promise.resolve(); });
  expect(state.update).toHaveBeenCalledWith({ tripId: "fixture-trip", patch: { categories: ["nature", "restaurants"] }, expectedMetadataRevision: 2 });
});
it("clears private trip controls and ignores a late failure after sign-out", async () => {
  let reject!: (error: Error) => void; state.update.mockReturnValue(new Promise((_resolve, fail) => { reject = fail; })); const node = await mount();
  await act(async () => { click(node, "Planner"); window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: false } })); reject(new Error("late")); await Promise.resolve(); });
  expect(node.textContent).toContain("Vault sign-in required"); expect(node.textContent).not.toContain("Synthetic private trip");
  await act(async () => window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: true } })));
  expect(node.textContent).toContain("Fixture overview"); expect(node.textContent).not.toContain("Trip mode could not be confirmed");
});
