// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
const state = vi.hoisted(() => ({ legs: [] as unknown[], remove: vi.fn(), add: vi.fn() }));
vi.mock("convex/react", () => ({ useQuery: () => [], useMutation: () => state.add }));
vi.mock("@/lib/hub-react", () => ({ useHubQuery: () => ({ data: state.legs }), useHubMutation: () => state.remove }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/ui/sheet", () => ({ Sheet: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
import { TripJourney } from "./trip-journey";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tripId = "fixture-trip" as Id<"trips">, a = "fixture-a" as Id<"tripLegs">;
let root: Root | undefined;
async function mount() { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<TripJourney tripId={tripId} trip={{ title: "Synthetic" }} open onClose={() => {}} />); }); return node; }
beforeEach(() => { state.legs = [{ _id: a, _creationTime: 1, tripId, city: "A", order: 0, lat: 1, lng: 2, revision: 3 }]; state.remove.mockResolvedValue(null); });
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.remove.mockReset(); state.add.mockReset(); document.body.innerHTML = ""; });
it("removes only the observed leg revision from the journey overlay", async () => {
  const node = await mount(); await act(async () => { node.querySelector<HTMLButtonElement>('[aria-label="remove A"]')!.click(); await Promise.resolve(); });
  expect(state.remove).toHaveBeenCalledWith({ legId: a, expectedRevision: 3 });
});
it("reports an unconfirmed removal", async () => {
  state.remove.mockRejectedValue(new Error("conflict")); const node = await mount();
  await act(async () => { node.querySelector<HTMLButtonElement>('[aria-label="remove A"]')!.click(); await Promise.resolve(); });
  expect(node.textContent).toContain("could not be removed");
});
