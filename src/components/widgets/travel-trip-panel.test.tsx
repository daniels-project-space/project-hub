// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";
const state = vi.hoisted(() => ({ full: undefined as unknown, stays: undefined as unknown, flights: undefined as unknown, error: undefined as string | undefined }));
vi.mock("convex/react", () => ({ useQuery: () => undefined, useMutation: () => vi.fn(), useAction: () => vi.fn() }));
vi.mock("@/lib/hub-react", () => ({ useHubQuery: (ref: Parameters<typeof getFunctionName>[0]) => { const name = getFunctionName(ref); return { data: name === "trips:getFull" ? state.full : name === "tripExtras:listStays" ? state.stays : state.flights, error: state.error }; }, useHubMutation: () => vi.fn(), useHubAction: () => vi.fn() }));
vi.mock("@/components/travel/budget-control", () => ({ BudgetControl: ({ total }: { total: number }) => <span>Budget total: {total}</span>, nightsBetween: (a?: string, b?: string) => a && b ? 2 : 0 }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
import { TripPanel } from "@/components/travel/trip-panel";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tripId = "trip" as Id<"trips">;
let root: Root | undefined;
async function mount(id: Id<"trips"> | null = tripId) { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<TripPanel tripId={id} />); }); return node; }
async function refresh(id: Id<"trips"> | null = tripId) { await act(async () => root!.render(<TripPanel tripId={id} />)); }
beforeEach(() => { state.full = { trip: { _id: tripId, title: "Synthetic", startDate: "2030-01-01", endDate: "2030-01-03" }, days: [], items: [{ priceGbp: 12 }] }; state.stays = undefined; state.flights = undefined; state.error = undefined; });
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; document.body.innerHTML = ""; });
it("does not show a partial total before stays and flights are loaded", async () => {
  const node = await mount(); expect(node.textContent).not.toContain("Budget total"); expect(node.textContent).toContain("Loading trip summary");
  state.stays = [{ priceGbp: 20, checkIn: "2030-01-01", checkOut: "2030-01-03" }]; await refresh(); expect(node.textContent).not.toContain("Budget total");
  state.flights = [{ priceGbp: 7 }]; await refresh(); expect(node.textContent).toContain("Budget total: 59"); expect(node.querySelector('a[href="/travel/trip"]')).not.toBeNull();
});
it("hides private totals and navigation immediately on sign-out", async () => {
  state.stays = []; state.flights = []; const node = await mount(); expect(node.textContent).toContain("Budget total: 12");
  await act(async () => window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: false } })));
  expect(node.textContent).not.toContain("Budget total"); expect(node.textContent).toContain("Vault sign-in required"); expect(node.querySelector("a")).toBeNull();
});
it("does not present a missing trip or failed query as zero spend", async () => {
  state.full = null; state.stays = []; state.flights = []; const node = await mount();
  expect(node.textContent).toContain("Trip unavailable"); expect(node.textContent).not.toContain("Budget total");
  state.full = { trip: { _id: tripId }, items: [] }; state.error = "Hub data could not be loaded."; await refresh();
  expect(node.textContent).toContain("Trip summary could not be loaded"); expect(node.textContent).not.toContain("Budget total");
});
it("prompts for a trip when none is selected", async () => {
  state.full = undefined; const node = await mount(null); expect(node.textContent).toContain("Select a trip first"); expect(node.textContent).not.toContain("Loading trip summary");
});
