// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { listHuntRequests } from "@/lib/hunt-request-journal";

const state = vi.hoisted(() => ({
  locked: false, hunt: { _id: "hunt-fixture", query: "Synthetic hunt", active: true, createdAt: 1, revision: 3 },
  status: null as null | { state: string; result: { found: boolean; summary: string } | null },
  run: vi.fn(), mutation: vi.fn(),
}));
vi.mock("@/lib/hub-react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useHubQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
      if (state.locked) return { data: undefined, error: "Vault sign-in required." };
      const name = getFunctionName(ref);
      return { data: name === "hunts:list" ? [state.hunt] : name === "alerts:list" || name === "wealth:getLivePrices" ? [] : state.status };
    },
    useHubMutation: () => state.mutation,
    useHubAction: () => state.run,
  };
});
import { HuntsWidget } from "./hunts-widget";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
async function mount() {
  const container = document.createElement("div"); document.body.append(container);
  await act(async () => { root = createRoot(container); root.render(<HuntsWidget />); });
  return container;
}
afterEach(() => {
  if (root) act(() => root?.unmount()); root = undefined;
  state.locked = false; state.status = null; state.run.mockReset(); state.mutation.mockReset();
  localStorage.clear(); document.body.innerHTML = "";
});
it("persists an identity before dispatch and keeps an unknown response across remount", async () => {
  state.run.mockImplementation(async (args: { requestId: string; expectedRevision: number }) => {
    expect(listHuntRequests(localStorage)).toEqual([{ huntId: "hunt-fixture", requestId: args.requestId, expectedRevision: 3 }]);
    throw new Error("lost response");
  });
  const container = await mount();
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="Check now"]')!;
  await act(async () => { button.click(); await Promise.resolve(); });
  expect(state.run).toHaveBeenCalledTimes(1);
  expect(button.disabled).toBe(true);
  expect(container.textContent).toContain("may still arrive");
  await act(async () => { root!.unmount(); root = createRoot(container); root.render(<HuntsWidget />); });
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Check now"]')?.disabled).toBe(true);
  expect(state.run).toHaveBeenCalledTimes(1);
});
it("does not dispatch when browser storage fails", async () => {
  const container = await mount();
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  try { await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Check now"]')!.click(); await Promise.resolve(); }); }
  finally { spy.mockRestore(); }
  expect(state.run).not.toHaveBeenCalled();
});
it("does not present locked data as empty or allow creation", async () => {
  state.locked = true;
  const container = await mount();
  expect(container.textContent).toContain("unavailable");
  expect(container.textContent).not.toContain("No hunts yet");
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Add hunt"]')?.disabled).toBe(true);
});
it("allows a confirmed completed status to be dismissed before another request", async () => {
  state.run.mockResolvedValue({ found: false, summary: "Synthetic result" });
  const container = await mount();
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Check now"]')!.click(); await Promise.resolve(); });
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Remove hunt"]')?.disabled).toBe(true);
  state.status = { state: "completed", result: { found: false, summary: "Synthetic result" } };
  await act(async () => { root!.render(<HuntsWidget />); });
  expect(container.textContent).toContain("Completed: Synthetic result");
  const dismiss = [...container.querySelectorAll("button")].find(button => button.textContent === "Dismiss status")!;
  await act(async () => { dismiss.click(); });
  expect(listHuntRequests(localStorage)).toEqual([]);
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Remove hunt"]')?.disabled).toBe(false);
});
