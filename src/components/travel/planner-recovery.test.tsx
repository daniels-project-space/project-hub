// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ drafts: [] as unknown[], recover: vi.fn(), onOpen: vi.fn() }));
vi.mock("@/lib/hub-react", () => ({ useHubQuery: () => ({ data: state.drafts }), useHubMutation: () => state.recover }));
import { PlannerRecovery } from "./planner-recovery";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { state.drafts = []; state.recover.mockReset(); state.onOpen.mockReset(); window.sessionStorage.clear(); document.body.innerHTML = ""; });
const draft = { _id: "draft", operationId: "synthetic-operation-0001", state: "conflict", newTrip: { title: "Synthetic plan" }, days: [{ dayIndex: 0, items: [{ title: "Synthetic stop" }] }] };
async function setup() { const node = document.createElement("div"); document.body.append(node); const root = createRoot(node); await act(async () => root.render(<PlannerRecovery onOpen={state.onOpen} />)); return { node, root }; }
function button(node: HTMLElement, label: string) { const result = [...node.querySelectorAll("button")].find(x => x.textContent?.trim() === label); if (!result) throw Error(`Missing ${label}`); return result; }
it("shows the saved itinerary and recovers it without clearing another operation", async () => {
  state.drafts = [draft]; state.recover.mockResolvedValue({ tripId: "saved-trip" });
  window.sessionStorage.setItem("project-hub:planner-operation:new", "different-operation-0002");
  const { node, root } = await setup();
  expect(node.textContent).toContain("Synthetic stop"); expect(node.textContent).toContain("may incur provider charges");
  await act(async () => { button(node, "Save as separate trip").click(); await Promise.resolve(); });
  expect(state.recover).toHaveBeenCalledWith({ draftId: "draft" }); expect(state.onOpen).not.toHaveBeenCalled();
  expect(node.textContent).toContain("Plan saved");
  expect(window.sessionStorage.getItem("project-hub:planner-operation:new")).toBe("different-operation-0002");
  await act(async () => root.unmount());
});
it("shows an uncertain outcome and opens a later confirmed result", async () => {
  state.drafts = [draft]; state.recover.mockRejectedValue(new Error("lost response"));
  window.sessionStorage.setItem("project-hub:planner-operation:new", draft.operationId);
  const { node, root } = await setup();
  await act(async () => { button(node, "Save as separate trip").click(); await Promise.resolve(); });
  expect(node.textContent).toContain("Saving could not be confirmed"); expect(state.onOpen).not.toHaveBeenCalled();
  state.drafts = [{ ...draft, state: "applied", tripId: "saved-trip" }];
  await act(async () => root.render(<PlannerRecovery onOpen={state.onOpen} />));
  await act(async () => button(node, "Open saved trip").click());
  expect(state.onOpen).toHaveBeenCalledWith("saved-trip"); expect(window.sessionStorage.getItem("project-hub:planner-operation:new")).toBeNull();
  await act(async () => root.unmount());
});
it("does not open a trip after the component is unmounted", async () => {
  state.drafts = [draft]; let resolve!: (value: { tripId: string }) => void;
  state.recover.mockReturnValue(new Promise(done => { resolve = done; }));
  const { node, root } = await setup();
  await act(async () => button(node, "Save as separate trip").click());
  await act(async () => root.unmount());
  await act(async () => { resolve({ tripId: "saved-trip" }); await Promise.resolve(); });
  expect(state.onOpen).not.toHaveBeenCalled();
});
