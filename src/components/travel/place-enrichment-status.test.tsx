// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "../../../convex/_generated/dataModel";
const state = vi.hoisted(() => ({ data: null as unknown, error: undefined as string | undefined, clear: vi.fn() }));
vi.mock("@/lib/hub-react", () => ({ useHubQuery: () => ({ data: state.data, error: state.error }), useHubMutation: () => state.clear }));
import { PlaceEnrichmentStatus } from "./place-enrichment-status";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tripId = "fixture-trip" as Id<"trips">, runId = "fixture-run" as Id<"placeEnrichmentRuns">;
let root: Root | undefined;
async function mount() { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<PlaceEnrichmentStatus tripId={tripId} />); }); return node; }
async function refresh() { await act(async () => root!.render(<PlaceEnrichmentStatus tripId={tripId} />)); }
beforeEach(() => { state.data = { runId, phase: "prepared", startedAt: 1 }; state.error = undefined; });
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.clear.mockReset(); document.body.innerHTML = ""; });
it("offers explicit recovery of only the observed prepared run", async () => {
  state.clear.mockResolvedValue(true); const node = await mount();
  await act(async () => { node.querySelector("button")!.click(); await Promise.resolve(); });
  expect(state.clear).toHaveBeenCalledWith({ tripId, expectedRunId: runId });
  expect(node.textContent).toContain("Preparation cleared");
});
it("does not offer recovery for a provider-started run", async () => {
  state.data = { runId, phase: "provider_started", startedAt: 1 }; const node = await mount();
  expect(node.textContent).toContain("outcome may be uncertain"); expect(node.querySelector("button")).toBeNull();
});
it("reports an unconfirmed response without claiming recovery", async () => {
  state.clear.mockRejectedValue(new Error("lost response")); const node = await mount();
  await act(async () => { node.querySelector("button")!.click(); await Promise.resolve(); });
  expect(node.textContent).toContain("Could not confirm"); expect(node.textContent).not.toContain("Preparation cleared");
});
it("hides prior status and fences a response after sign-out", async () => {
  let finish!: (value: boolean) => void; state.clear.mockReturnValue(new Promise<boolean>(resolve => { finish = resolve; }));
  const node = await mount();
  await act(async () => { node.querySelector("button")!.click(); window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: false } })); finish(true); await Promise.resolve(); });
  expect(node.textContent).toBe("");
  state.data = null; await refresh();
  await act(async () => window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: true } })));
  expect(node.textContent).toBe("");
});
it("hides an old result when a different run appears", async () => {
  state.clear.mockResolvedValue(false); const node = await mount();
  await act(async () => { node.querySelector("button")!.click(); await Promise.resolve(); });
  expect(node.textContent).toContain("run changed");
  state.data = { runId: "new-run", phase: "provider_started", startedAt: 2 }; await refresh();
  expect(node.textContent).not.toContain("run changed");
});
