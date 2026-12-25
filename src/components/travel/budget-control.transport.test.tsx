// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { HubConflictError } from "@/lib/hub-realtime-client";
const state = vi.hoisted(() => ({ snapshot: null as unknown, error: undefined as string | undefined, update: vi.fn() }));
vi.mock("@/lib/hub-react", () => ({ useHubQuery: () => ({ data: state.snapshot, error: state.error }), useHubMutation: () => state.update }));
import { BudgetControl } from "./budget-control";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tripId = "fixture-trip" as Id<"trips">;
let root: Root | undefined;
async function mount() { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<BudgetControl tripId={tripId} total={50} />); }); return node; }
async function refresh() { await act(async () => root!.render(<BudgetControl tripId={tripId} total={50} />)); }
function change(input: HTMLInputElement, value: string) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }
function click(node: HTMLElement, label: string) { const result = [...node.querySelectorAll("button")].find(button => button.textContent?.includes(label)); if (!result) throw Error(`Missing ${label}`); result.click(); }
const pointer = (node: Element, name: string) => node.dispatchEvent(new MouseEvent(name, { bubbles: true }));
beforeEach(() => { state.snapshot = { budgetGbp: 100, revision: 0 }; state.error = undefined; });
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.update.mockReset(); document.body.innerHTML = ""; });
it("preserves a drag draft and its starting revision across a remote change", async () => {
  state.update.mockRejectedValueOnce(new HubConflictError()).mockResolvedValue("trip");
  const node = await mount(), input = node.querySelector<HTMLInputElement>('input[type="range"]')!;
  await act(async () => { pointer(input, "pointerdown"); change(input, "300"); });
  state.snapshot = { budgetGbp: 200, revision: 1 }; await refresh();
  expect(input.value).toBe("300");
  await act(async () => { pointer(input, "pointerup"); await Promise.resolve(); });
  expect(state.update).toHaveBeenCalledWith({ tripId, patch: { budgetGbp: 300 }, expectedBudgetRevision: 0 });
  expect(node.textContent).toContain("Budget changed elsewhere"); expect(input.value).toBe("300");
  await act(async () => { click(node, "Apply my draft"); await Promise.resolve(); });
  expect(state.update).toHaveBeenLastCalledWith({ tripId, patch: { budgetGbp: 300 }, expectedBudgetRevision: 1 });
});
it("does not double-submit when release events repeat and waits for the updated snapshot", async () => {
  let finish!: () => void; state.update.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
  const node = await mount(), input = node.querySelector<HTMLInputElement>('input[type="range"]')!;
  await act(async () => { pointer(input, "pointerdown"); change(input, "300"); });
  await act(async () => { pointer(input, "pointerup"); pointer(input, "pointerup"); });
  expect(state.update).toHaveBeenCalledTimes(1);
  await act(async () => { finish(); await Promise.resolve(); });
  expect(input.disabled).toBe(true); expect(node.textContent).toContain("Updating budget");
  state.snapshot = { budgetGbp: 300, revision: 1 }; await refresh(); expect(input.disabled).toBe(false);
});
it("retains and explicitly retries the exact uncertain budget request", async () => {
  state.update.mockRejectedValueOnce(new Error("lost response")).mockResolvedValue("trip");
  const node = await mount(), input = node.querySelector<HTMLInputElement>('input[type="range"]')!;
  await act(async () => { pointer(input, "pointerdown"); change(input, "300"); });
  await act(async () => { pointer(input, "pointerup"); await Promise.resolve(); });
  expect(node.textContent).toContain("could not be confirmed"); expect(input.value).toBe("300");
  await act(async () => { click(node, "Retry the same change"); await Promise.resolve(); });
  expect(state.update.mock.calls[1]).toEqual(state.update.mock.calls[0]);
});
it("does not write when a slider gesture leaves the budget unchanged", async () => {
  const node = await mount(), input = node.querySelector<HTMLInputElement>('input[type="range"]')!;
  await act(async () => { pointer(input, "pointerdown"); pointer(input, "pointerup"); });
  expect(state.update).not.toHaveBeenCalled();
});
it("hides budget on sign-out and retains the uncertain operation after a late response", async () => {
  let finish!: () => void; state.update.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue("trip");
  const node = await mount(), input = node.querySelector<HTMLInputElement>('input[type="range"]')!;
  await act(async () => { pointer(input, "pointerdown"); change(input, "300"); });
  await act(async () => { pointer(input, "pointerup"); window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: false } })); finish(); await Promise.resolve(); });
  expect(node.querySelector('input[type="range"]')).toBeNull(); expect(node.textContent).not.toContain("300");
  await act(async () => { window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: true } })); });
  expect(node.textContent).toContain("could not be confirmed");
  await act(async () => { click(node, "Retry the same change"); await Promise.resolve(); });
  expect(state.update.mock.calls[1]).toEqual(state.update.mock.calls[0]);
});
it("turns on an unset budget using the default and observed revision", async () => {
  state.snapshot = { revision: 0 }; state.update.mockResolvedValue("trip");
  const node = await mount();
  await act(async () => { node.querySelector<HTMLButtonElement>('[aria-label="toggle budget"]')!.click(); await Promise.resolve(); });
  expect(state.update).toHaveBeenCalledWith({ tripId, patch: { budgetGbp: 1000 }, expectedBudgetRevision: 0 });
});
