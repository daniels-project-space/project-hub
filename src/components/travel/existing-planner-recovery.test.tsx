// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ review: undefined as unknown, drafts: [] as unknown[], apply: vi.fn() }));
vi.mock("@/lib/hub-react", () => ({
  useHubQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => ({ data: args === "skip" ? undefined : getFunctionName(ref) === "trips:listPlannerDrafts" ? state.drafts : state.review }),
  useHubMutation: () => state.apply,
}));
import { ExistingPlannerRecovery } from "./existing-planner-recovery";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tripId = "fixture-trip" as never, draftId = "fixture-draft" as never;
const review = { draftId, tripId, operationId: "synthetic-operation-0001", state: "conflict", itineraryVersion: "a".repeat(64), proposedDays: [{ dayIndex: 0, items: [{ title: "Generated stop" }] }], current: { trip: { title: "Fixture" }, days: [{ _id: "day", dayIndex: 0 }], items: [{ _id: "item", dayId: "day", title: "Current stop", priceGbp: 20 }] } };
afterEach(() => { state.review = undefined; state.drafts = []; state.apply.mockReset(); document.body.innerHTML = ""; window.sessionStorage.clear(); });
async function setup() { state.drafts = [{ _id: draftId, state: "conflict" }]; state.review = review; const node = document.createElement("div"); document.body.append(node); const root = createRoot(node); await act(async () => root.render(<ExistingPlannerRecovery tripId={tripId} />)); return { node, root }; }
function button(node: HTMLElement, label: string) { const result = [...node.querySelectorAll("button")].find(x => x.textContent?.trim() === label); if (!result) throw Error(`Missing ${label}`); return result; }
it("requires review and explicit confirmation before applying the observed version", async () => {
  const { node, root } = await setup(); state.apply.mockResolvedValue({ tripId });
  await act(async () => button(node, "Review request").click());
  expect(node.textContent).toContain("Current stop"); expect(node.textContent).toContain("Generated stop");
  expect(node.textContent).toContain("may incur provider charges"); expect(button(node, "Apply reviewed itinerary").disabled).toBe(true);
  await act(async () => node.querySelector("input[type=checkbox]")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await act(async () => { button(node, "Apply reviewed itinerary").click(); await Promise.resolve(); });
  expect(state.apply).toHaveBeenCalledWith({ draftId, expectedItineraryVersion: "a".repeat(64) });
  await act(async () => root.unmount());
});
it("requires confirmation again when the current trip changes", async () => {
  const { node, root } = await setup();
  await act(async () => button(node, "Review request").click());
  await act(async () => node.querySelector("input[type=checkbox]")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(button(node, "Apply reviewed itinerary").disabled).toBe(false);
  state.review = { ...review, itineraryVersion: "b".repeat(64), current: { ...review.current, items: [{ ...review.current.items[0], title: "Newer edit" }] } };
  await act(async () => root.render(<ExistingPlannerRecovery tripId={tripId} />));
  expect(node.textContent).toContain("Newer edit"); expect(button(node, "Apply reviewed itinerary").disabled).toBe(true);
  await act(async () => root.unmount());
});
it("keeps the operation identity after an unconfirmed response", async () => {
  const { node, root } = await setup(); state.apply.mockRejectedValue(new Error("lost response"));
  window.sessionStorage.setItem(`project-hub:planner-operation:trip:${tripId}`, review.operationId);
  await act(async () => button(node, "Review request").click());
  await act(async () => node.querySelector("input[type=checkbox]")!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await act(async () => { button(node, "Apply reviewed itinerary").click(); await Promise.resolve(); });
  expect(node.textContent).toContain("replacement could not be confirmed");
  expect(window.sessionStorage.getItem(`project-hub:planner-operation:trip:${tripId}`)).toBe(review.operationId);
  await act(async () => root.unmount());
});
