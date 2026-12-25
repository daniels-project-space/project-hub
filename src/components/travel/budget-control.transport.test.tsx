// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
import { HubConflictError } from "@/lib/hub-realtime-client";
const state = vi.hoisted(() => ({ snapshot: null as unknown, error: undefined as string | undefined, update: vi.fn() }));
vi.mock("@/lib/hub-react", () => ({ useHubQuery: () => ({ data: state.snapshot, error: state.error }), useHubMutation: () => state.update }));
import { BudgetControl } from "./budget-control";
import { useTripBudget } from "./use-trip-budget";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tripId = "fixture-trip" as Id<"trips">;
let root: Root | undefined;
async function mount() { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<BudgetControl tripId={tripId} total={50} />); }); return node; }
async function refresh() { await act(async () => root!.render(<BudgetControl tripId={tripId} total={50} />)); }
function change(input: HTMLInputElement, value: string) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }
function click(node: HTMLElement, label: string) { const result = [...node.querySelectorAll("button")].find(button => button.textContent?.includes(label)); if (!result) throw Error(`Missing ${label}`); result.click(); }
const pointer = (node: Element, name: string) => node.dispatchEvent(new MouseEvent(name, { bubbles: true }));
beforeEach(() => { window.sessionStorage.clear(); state.snapshot = { budgetGbp: 100, revision: 0 }; state.error = undefined; });
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; vi.restoreAllMocks(); state.update.mockReset(); window.sessionStorage.clear(); document.body.innerHTML = ""; });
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

it("restores a pending request and its draft after the control remounts", async () => {
  state.update.mockRejectedValueOnce(new Error("lost response")).mockResolvedValue("trip");
  let node = await mount(), input = node.querySelector<HTMLInputElement>('input[type="range"]')!;
  await act(async () => { pointer(input, "pointerdown"); change(input, "300"); });
  await act(async () => { pointer(input, "pointerup"); await Promise.resolve(); });
  const request = state.update.mock.calls[0][0];
  await act(async () => { root!.unmount(); root = undefined; });
  node = await mount(); input = node.querySelector<HTMLInputElement>('input[type="range"]')!;
  expect(input.value).toBe("300"); expect(node.textContent).toContain("could not be confirmed");
  await act(async () => { click(node, "Retry the same change"); await Promise.resolve(); });
  expect(state.update.mock.calls[1][0]).toEqual(request);
});
it("does not dispatch when the recovery record cannot be stored", async () => {
  state.update.mockResolvedValue("trip"); const node = await mount(), input = node.querySelector<HTMLInputElement>('input[type="range"]')!;
  await act(async () => { pointer(input, "pointerdown"); change(input, "300"); });
  const fail = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  await act(async () => { pointer(input, "pointerup"); await Promise.resolve(); });
  expect(state.update).not.toHaveBeenCalled(); expect(node.textContent).toContain("recovery storage");
  fail.mockRestore();
});

it("does not replace another mounted control's saved draft", async () => {
  const node = document.createElement("div"); document.body.append(node);
  await act(async () => { root = createRoot(node); root.render(<><section id="first"><BudgetControl tripId={tripId} total={50} /></section><section id="second"><BudgetControl tripId={tripId} total={50} /></section></>); });
  const first = node.querySelector<HTMLElement>("#first")!, second = node.querySelector<HTMLElement>("#second")!;
  const firstInput = first.querySelector<HTMLInputElement>('input[type="range"]')!;
  await act(async () => { pointer(firstInput, "pointerdown"); change(firstInput, "300"); });
  expect(second.textContent).toContain("Another budget control changed");
  expect(second.querySelector<HTMLInputElement>('input[type="range"]')!.disabled).toBe(true);
  await act(async () => { click(second, "Replace this draft with the saved one"); });
  const secondInput = second.querySelector<HTMLInputElement>('input[type="range"]')!;
  expect(secondInput.value).toBe("300");
  await act(async () => { change(secondInput, "400"); });
  expect(first.textContent).toContain("Another budget control changed"); expect(firstInput.value).toBe("300");
  await act(async () => { pointer(firstInput, "pointerup"); });
  expect(state.update).not.toHaveBeenCalled();
  const saved = JSON.parse(window.sessionStorage.getItem("project-hub:trip-budget:v1:" + tripId)!);
  expect(saved.draft.value).toBe(400);
});
it("retains the request when clearing its recovery record fails after confirmation", async () => {
  let finish!: () => void; state.update.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; })).mockResolvedValue("trip");
  const node = await mount(), input = node.querySelector<HTMLInputElement>('input[type="range"]')!;
  await act(async () => { pointer(input, "pointerdown"); change(input, "300"); });
  await act(async () => { pointer(input, "pointerup"); });
  const original = state.update.mock.calls[0][0];
  const fail = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  await act(async () => { finish(); await Promise.resolve(); });
  expect(node.textContent).toContain("recovery storage"); fail.mockRestore();
  await act(async () => { click(node, "Retry storage"); });
  await act(async () => { click(node, "Retry the same change"); await Promise.resolve(); });
  expect(state.update.mock.calls[1][0]).toEqual(original);
});

it("does not write an unchanged unset budget on a begin/commit gesture", async () => {
  state.snapshot = { revision: 0 };
  function Harness() { const editor = useTripBudget(tripId); return <><button onClick={editor.begin}>Begin</button><button onClick={editor.commit}>Commit</button></>; }
  const node = document.createElement("div"); document.body.append(node);
  await act(async () => { root = createRoot(node); root.render(<Harness />); });
  await act(async () => { click(node, "Begin"); }); await act(async () => { click(node, "Commit"); });
  expect(state.update).not.toHaveBeenCalled();
});
it("clears the stored amount after a confirmed save", async () => {
  state.update.mockResolvedValue("trip"); const node = await mount(), input = node.querySelector<HTMLInputElement>('input[type="range"]')!;
  await act(async () => { pointer(input, "pointerdown"); change(input, "300"); });
  await act(async () => { pointer(input, "pointerup"); await Promise.resolve(); });
  const saved = JSON.parse(window.sessionStorage.getItem("project-hub:trip-budget:v1:" + tripId)!);
  expect(saved.draft).toBeNull(); expect(saved.pending).toBeNull(); expect(JSON.stringify(saved)).not.toContain("300");
});
it("keeps a recovered draft when retry discovers a newer committed budget", async () => {
  state.update.mockRejectedValueOnce(new Error("lost response")).mockRejectedValueOnce(new HubConflictError()).mockResolvedValue("trip");
  const node = await mount(), input = node.querySelector<HTMLInputElement>('input[type="range"]')!;
  await act(async () => { pointer(input, "pointerdown"); change(input, "300"); });
  await act(async () => { pointer(input, "pointerup"); await Promise.resolve(); });
  state.snapshot = { budgetGbp: 500, revision: 2 }; await refresh();
  await act(async () => { click(node, "Retry the same change"); await Promise.resolve(); });
  expect(node.textContent).toContain("Budget changed elsewhere"); expect(input.value).toBe("300");
  await act(async () => { click(node, "Apply my draft"); await Promise.resolve(); });
  expect(state.update).toHaveBeenLastCalledWith({ tripId, patch: { budgetGbp: 300 }, expectedBudgetRevision: 2 });
});
it("does not overwrite a corrupt recovery record", async () => {
  window.sessionStorage.setItem("project-hub:trip-budget:v1:" + tripId, "not-json");
  const node = await mount(); expect(node.textContent).toContain("recovery storage");
  await act(async () => { click(node, "Retry storage"); });
  expect(window.sessionStorage.getItem("project-hub:trip-budget:v1:" + tripId)).toBe("not-json");
  expect(state.update).not.toHaveBeenCalled();
});
