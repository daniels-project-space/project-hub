// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { HubConflictError } from "@/lib/hub-realtime-client";
const state = vi.hoisted(() => ({ data: {} as unknown, error: undefined as string | undefined, reorder: vi.fn(), start: (() => {}) as () => void, end: (() => {}) as (event: unknown) => void }));
vi.mock("@/lib/hub-react", () => ({ useHubQuery: () => ({ data: state.data, error: state.error }), useHubMutation: () => state.reorder }));
vi.mock("@dnd-kit/core", () => ({ DndContext: ({ children, onDragStart, onDragEnd }: { children: ReactNode; onDragStart: () => void; onDragEnd: (event: unknown) => void }) => { state.start = onDragStart; state.end = onDragEnd; return <div>{children}</div>; }, PointerSensor: class {}, useSensor: () => ({}), useSensors: () => [], closestCenter: () => null }));
vi.mock("@dnd-kit/sortable", () => ({ SortableContext: ({ children }: { children: ReactNode }) => <>{children}</>, verticalListSortingStrategy: () => null, useSortable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, transform: null, transition: undefined, isDragging: false }) }));
import { GuardedItineraryTimeline } from "./guarded-itinerary-timeline";
import type { TripItem } from "./itinerary-timeline";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tripId = "fixture-trip" as Id<"trips">, dayId = "fixture-day" as Id<"tripDays">;
const id = (v: string) => v as Id<"tripItems">;
const item = (v: string, tags: string[]): TripItem => ({ _id: id(v), dayId, title: v, kind: "place", tags });
const items = [item("a", ["restaurants"]), item("hidden", ["nature"]), item("b", ["restaurants"])];
let root: Root | undefined;
function content(rows: TripItem[]) { return <GuardedItineraryTimeline tripId={tripId} days={[{ _id: dayId, dayIndex: 0 }]} items={rows} enabledCategories={["restaurants"]} onSetStatus={() => {}} onRemoveItem={() => {}} onAddItem={() => {}} />; }
async function mount() { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(content(items)); }); return node; }
async function refresh(rows: TripItem[]) { await act(async () => root!.render(content(rows))); }
function click(node: HTMLElement, label: string) { const result = [...node.querySelectorAll("button")].find(button => button.textContent?.includes(label)); if (!result) throw Error(`Missing ${label}`); result.click(); }
const drop = () => state.end({ active: { id: id("b") }, over: { id: id("a") } });
beforeEach(() => { state.data = { revision: 0 }; state.error = undefined; });
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.reorder.mockReset(); document.body.innerHTML = ""; });
it("captures the full starting order and preserves hidden items across a remote reorder", async () => {
  state.reorder.mockRejectedValue(new HubConflictError());
  const node = await mount(); await act(async () => state.start());
  await refresh([items[1], items[0], items[2]]);
  await act(async () => { drop(); await Promise.resolve(); });
  expect(state.reorder).toHaveBeenCalledWith({ dayId, orderedItemIds: [id("b"), id("hidden"), id("a")], expectedOrderedItemIds: [id("a"), id("hidden"), id("b")] });
  expect(node.textContent).toContain("changed elsewhere");
});
it("retries the exact uncertain reorder and waits for the subscription", async () => {
  state.reorder.mockRejectedValueOnce(new Error("lost response")).mockResolvedValue(null);
  const node = await mount(); await act(async () => state.start());
  await act(async () => { drop(); await Promise.resolve(); });
  expect(node.textContent).toContain("could not be confirmed");
  await act(async () => { click(node, "Retry the same reorder"); await Promise.resolve(); });
  expect(state.reorder.mock.calls[1]).toEqual(state.reorder.mock.calls[0]); expect(node.textContent).toContain("Updating itinerary");
  await refresh([items[2], items[1], items[0]]); expect(node.textContent).not.toContain("Updating itinerary");
});
it("hides data on sign-out and fences a late response", async () => {
  let finish!: () => void; state.reorder.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue(null);
  const node = await mount(); await act(async () => state.start());
  await act(async () => { drop(); window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: false } })); finish(); await Promise.resolve(); });
  expect(node.textContent).toContain("Vault sign-in required"); expect(node.textContent).not.toContain("hidden");
  await act(async () => window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: true } })));
  await act(async () => { click(node, "Retry the same reorder"); await Promise.resolve(); });
  expect(state.reorder.mock.calls[1]).toEqual(state.reorder.mock.calls[0]);
});
it("does not render private itinerary before the protected snapshot is ready", async () => {
  state.data = undefined; const node = await mount();
  expect(node.textContent).toBe("Loading itinerary…"); expect(node.querySelector("ul")).toBeNull();
});
