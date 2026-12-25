// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";
const state = vi.hoisted(() => ({ legs: [] as unknown[], update: vi.fn(), apply: vi.fn(), reorder: vi.fn(), remove: vi.fn(), route: vi.fn(), add: vi.fn(), geocode: vi.fn() }));
vi.mock("convex/react", () => ({ useQuery: () => undefined, useMutation: () => state.add, useAction: () => vi.fn() }));
vi.mock("@/lib/travel/geocode", () => ({ geocodePlace: state.geocode }));
vi.mock("@/lib/hub-react", () => ({
  useHubQuery: (ref: Parameters<typeof getFunctionName>[0]) => ({ data: getFunctionName(ref) === "trips:getBudget" ? { revision: 0 } : state.legs }),
  useHubAction: () => state.route,
  useHubMutation: (ref: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(ref);
    if (name === "tripExtras:addLeg") return state.add;
    if (name === "tripExtras:updateLeg") return state.update;
    if (name === "tripExtras:applyLegRoute") return state.apply;
    if (name === "tripExtras:reorderLegs") return state.reorder;
    return state.remove;
  },
}));
import { TripLegs } from "./trip-journeys";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tripId = "fixture-trip" as Id<"trips">, a = "fixture-a" as Id<"tripLegs">, b = "fixture-b" as Id<"tripLegs">;
let root: Root | undefined;
async function mount() { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<TripLegs tripId={tripId} />); }); return node; }
beforeEach(() => { window.sessionStorage.clear(); state.legs = [{ _id: a, _creationTime: 1, tripId, city: "A", order: 0, lat: 1, lng: 2, revision: 3 }, { _id: b, _creationTime: 2, tripId, city: "B", order: 1, lat: 3, lng: 4, revision: 5 }]; state.update.mockResolvedValue(b); state.apply.mockResolvedValue(b); state.reorder.mockResolvedValue(null); state.remove.mockResolvedValue(null); });
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; for (const fn of [state.update, state.apply, state.reorder, state.remove, state.route, state.add, state.geocode]) fn.mockReset(); window.sessionStorage.clear(); document.body.innerHTML = ""; });
it("binds a delayed route result to the original two revisions", async () => {
  let finish!: (value: unknown) => void; state.route.mockReturnValue(new Promise(resolve => { finish = resolve; })); state.apply.mockRejectedValue(new Error("conflict"));
  const node = await mount();
  await act(async () => { node.querySelector<HTMLButtonElement>('[aria-label="Car to B"]')!.click(); await Promise.resolve(); });
  expect(state.update).toHaveBeenCalledWith({ legId: b, expectedRevision: 5, patch: { transportMode: "car" } });
  await act(async () => { finish({ available: true, durationText: "20 min", distanceText: "5 km", polyline: "fixture" }); await Promise.resolve(); });
  expect(state.apply).toHaveBeenCalledWith({ tripId, previousLegId: a, legId: b, expectedPreviousRevision: 3, expectedRevision: 6, mode: "car", route: { duration: "20 min", distance: "5 km", polyline: "fixture" } });
  expect(node.textContent).toContain("could not be confirmed");
});
it("does not contact the route provider when the observed mode change conflicts", async () => {
  state.update.mockRejectedValue(new Error("conflict")); const node = await mount();
  await act(async () => { node.querySelector<HTMLButtonElement>('[aria-label="Train to B"]')!.click(); await Promise.resolve(); });
  expect(state.route).not.toHaveBeenCalled(); expect(node.textContent).toContain("could not be confirmed");
});
it("sends observed order and revision for reorder and removal", async () => {
  const node = await mount();
  await act(async () => { node.querySelector<HTMLButtonElement>('[aria-label="move down"]')!.click(); node.querySelector<HTMLButtonElement>('[aria-label="remove B"]')!.click(); await Promise.resolve(); });
  expect(state.reorder).toHaveBeenCalledWith({ tripId, orderedIds: [b, a], expectedOrderedIds: [a, b] });
  expect(state.remove).toHaveBeenCalledWith({ legId: b, expectedRevision: 5 });
});

it("does not submit a fallback add after a lost add response", async () => {
  state.geocode.mockResolvedValue({ name: "Fixture city", lat: 1, lng: 2 });
  state.add.mockRejectedValueOnce(new Error("lost response")).mockResolvedValue("leg");
  const node = await mount(), input = node.querySelector<HTMLInputElement>('input[placeholder="Add destination (city)…"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Fixture city"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  const addButton = [...node.querySelectorAll("button")].find(button => button.textContent?.trim() === "Add")!;
  await act(async () => { addButton.click(); await Promise.resolve(); await Promise.resolve(); });
  expect(state.add).toHaveBeenCalledTimes(1); expect(node.textContent).toContain("Pending stop: Fixture city");
  await act(async () => { [...node.querySelectorAll("button")].find(button => button.textContent?.includes("Retry the same stop"))!.click(); await Promise.resolve(); });
  expect(state.add).toHaveBeenCalledTimes(2); expect(state.add.mock.calls[1][0]).toEqual(state.add.mock.calls[0][0]);
});
