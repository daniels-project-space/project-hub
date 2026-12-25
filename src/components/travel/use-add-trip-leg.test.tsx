// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";
const state = vi.hoisted(() => ({ add: vi.fn(), cancel: vi.fn(), data: { revision: 0 } as unknown }));
vi.mock("@/lib/hub-react", () => ({ useHubQuery: () => ({ data: state.data }), useHubMutation: (ref: Parameters<typeof getFunctionName>[0]) => getFunctionName(ref) === "tripExtras:cancelLegAdd" ? state.cancel : state.add }));
import { useAddTripLeg } from "./use-add-trip-leg";
import { readLegAdd, writeLegAdd } from "@/lib/travel/leg-add-journal";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tripId = "fixture-trip" as Id<"trips">;
let root: Root | undefined;
function Harness({ slot = "editor" }: { slot?: "editor" | "journey" }) {
  const leg = useAddTripLeg(tripId, slot);
  return <div><button disabled={!leg.ready || leg.busy || !!leg.pending} onClick={() => void leg.start({ city: "Synthetic stop", lat: 1, lng: 2 })}>Add</button><button disabled={!leg.pending || leg.busy} onClick={() => void leg.retry()}>Retry</button><button disabled={!leg.pending || leg.busy} onClick={() => void leg.stopRetrying()}>Check and stop</button><span>{leg.notice}</span><span>{leg.pending?.city}</span></div>;
}
async function mount(slot: "editor" | "journey" = "editor") { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<Harness slot={slot} />); }); return node; }
function click(node: HTMLElement, label: string) { const button = [...node.querySelectorAll("button")].find(x => x.textContent === label); if (!button) throw Error("Missing button"); button.click(); }
beforeEach(() => { window.sessionStorage.clear(); state.data = { revision: 0 }; });
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.add.mockReset(); state.cancel.mockReset(); vi.restoreAllMocks(); window.sessionStorage.clear(); document.body.innerHTML = ""; });
for (const slot of ["editor", "journey"] as const) {
  it(`restores and retries the same uncertain ${slot} request after remount`, async () => {
    state.add.mockRejectedValueOnce(new Error("lost response")).mockResolvedValue("leg");
    const node = await mount(slot);
    await act(async () => { click(node, "Add"); await Promise.resolve(); });
    const saved = readLegAdd(window.sessionStorage, tripId, slot); expect(saved?.city).toBe("Synthetic stop");
    const first = state.add.mock.calls[0][0]; expect(first.operationId).toBe(saved?.operationId);
    await act(async () => { root!.unmount(); root = createRoot(node); root.render(<Harness slot={slot} />); });
    expect(node.textContent).toContain("previous stop could not be confirmed");
    await act(async () => { click(node, "Retry"); await Promise.resolve(); });
    expect(state.add.mock.calls[1][0]).toEqual(first); expect(readLegAdd(window.sessionStorage, tripId, slot)).toBeNull();
  });
}
it("does not dispatch when write-ahead storage fails", async () => {
  const node = await mount(); vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  await act(async () => { click(node, "Add"); await Promise.resolve(); });
  expect(state.add).not.toHaveBeenCalled(); expect(node.textContent).toContain("No stop was sent");
});
it("retains the request when the server response arrives after sign-out", async () => {
  let finish!: (value: string) => void; state.add.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const node = await mount(); await act(async () => { click(node, "Add"); window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: false } })); finish("leg"); await Promise.resolve(); });
  expect(node.textContent).not.toContain("Synthetic stop"); expect(readLegAdd(window.sessionStorage, tripId, "editor")?.city).toBe("Synthetic stop");
});
it("does not enable new writes if a saved request is corrupt", async () => {
  window.sessionStorage.setItem(`project-hub:trip-leg-add:v1:editor:${tripId}`, "{bad json"); const node = await mount();
  expect(node.textContent).toContain("could not be read"); expect(node.querySelector<HTMLButtonElement>("button")!.disabled).toBe(true); expect(state.add).not.toHaveBeenCalled();
});

for (const outcome of ["added", "cancelled"] as const) {
  it(`clears the journal only after the backend confirms ${outcome}`, async () => {
    state.add.mockRejectedValue(new Error("lost response")); state.cancel.mockResolvedValue({ status: outcome });
    const node = await mount(); await act(async () => { click(node, "Add"); await Promise.resolve(); });
    const request = readLegAdd(window.sessionStorage, tripId, "editor");
    await act(async () => { click(node, "Check and stop"); await Promise.resolve(); });
    expect(state.cancel).toHaveBeenCalledWith(request); expect(readLegAdd(window.sessionStorage, tripId, "editor")).toBeNull();
    expect(node.textContent).toContain(outcome === "added" ? "already processed" : "was cancelled");
  });
}
it("retains recovery if checking the pending request loses its response", async () => {
  state.add.mockRejectedValue(new Error("lost add")); state.cancel.mockRejectedValue(new Error("lost check"));
  const node = await mount(); await act(async () => { click(node, "Add"); await Promise.resolve(); });
  const request = readLegAdd(window.sessionStorage, tripId, "editor");
  await act(async () => { click(node, "Check and stop"); await Promise.resolve(); });
  expect(readLegAdd(window.sessionStorage, tripId, "editor")).toEqual(request); expect(node.textContent).toContain("could not be checked");
});

it("does not erase a changed journal after a delayed response", async () => {
  let finish!: (value: string) => void; state.add.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const node = await mount(); await act(async () => { click(node, "Add"); await Promise.resolve(); });
  const request = readLegAdd(window.sessionStorage, tripId, "editor")!;
  writeLegAdd(window.sessionStorage, tripId, "editor", { ...request, city: "Newer draft" });
  await act(async () => { finish("leg"); await Promise.resolve(); });
  expect(readLegAdd(window.sessionStorage, tripId, "editor")?.city).toBe("Newer draft");
  expect(node.textContent).toContain("could not be confirmed");
});

it("does not dispatch when storage silently drops the journal", async () => {
  const node = await mount(); vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {});
  await act(async () => { click(node, "Add"); await Promise.resolve(); });
  expect(state.add).not.toHaveBeenCalled(); expect(node.textContent).toContain("No stop was sent");
});
