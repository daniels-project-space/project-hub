// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ data: undefined as unknown, error: undefined as string | undefined, action: vi.fn() }));
vi.mock("@/lib/hub-react", () => ({ useHubQuery: () => ({ data: state.data, error: state.error }), useHubAction: () => state.action }));
import { FlightChip } from "./flight-chip";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
async function mount() { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<FlightChip />); }); return node; }
async function refresh() { await act(async () => root!.render(<FlightChip />)); }
function change(input: HTMLInputElement, value: string) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }
const check = (node: HTMLElement) => [...node.querySelectorAll("button")].find(button => button.textContent?.trim() === "Check")!;
beforeEach(() => { state.data = []; state.error = undefined; });
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.action.mockReset(); document.body.innerHTML = ""; });
it("does not run a lookup while the owner session is unavailable", async () => {
  state.data = undefined; const node = await mount();
  expect(node.querySelector("input")!.disabled).toBe(true); expect(check(node).disabled).toBe(true);
  state.error = "Vault sign-in required."; await refresh(); expect(node.textContent).toContain("Vault sign-in required"); expect(state.action).not.toHaveBeenCalled();
});
it("sends an explicit lookup through the authenticated action", async () => {
  state.action.mockResolvedValue({ available: false, reason: "AeroDataBox API key not configured" });
  const node = await mount(); await act(async () => change(node.querySelector("input")!, "ba432"));
  await act(async () => { check(node).click(); await Promise.resolve(); });
  expect(state.action).toHaveBeenCalledOnce(); expect(state.action).toHaveBeenCalledWith({ flightNo: "BA432" });
  expect(node.textContent).toContain("Flight status disabled");
});
it("does not show a stale response after the flight number changes", async () => {
  let finish!: (value: unknown) => void; state.action.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const node = await mount(), input = node.querySelector("input")!;
  await act(async () => change(input, "BA432"));
  await act(async () => { check(node).click(); });
  await act(async () => { change(input, "BA999"); finish({ available: true, flightNo: "BA432", status: "Delayed", departure: {}, arrival: {} }); await Promise.resolve(); });
  expect(input.value).toBe("BA999"); expect(node.textContent).not.toContain("Delayed"); expect(state.action).toHaveBeenCalledOnce();
});
it("clears private input on cross-tab sign-out and fences a late response", async () => {
  let finish!: (value: unknown) => void; state.action.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const node = await mount(); await act(async () => change(node.querySelector("input")!, "BA432"));
  await act(async () => { check(node).click(); window.dispatchEvent(new StorageEvent("storage", { key: "project-hub-session-change", newValue: JSON.stringify({ authenticated: false }) })); finish({ available: true, flightNo: "BA432", status: "Delayed", departure: {}, arrival: {} }); await Promise.resolve(); });
  expect(node.textContent).toContain("Vault sign-in required"); expect(node.textContent).not.toContain("Delayed"); expect(node.querySelector("input")).toBeNull();
  await act(async () => window.dispatchEvent(new CustomEvent("hub-session-changed", { detail: { authenticated: true } })));
  expect(node.querySelector("input")!.value).toBe(""); expect(node.textContent).not.toContain("Delayed");
});
it("does not retry an uncertain paid-capable lookup automatically", async () => {
  state.action.mockRejectedValue(new Error("unavailable"));
  const node = await mount(); await act(async () => change(node.querySelector("input")!, "BA432"));
  await act(async () => { check(node).click(); await Promise.resolve(); });
  expect(state.action).toHaveBeenCalledOnce(); expect(node.textContent).toContain("could not be confirmed");
});

it("clears prior flight data when the server rejects the session without a logout event", async () => {
  state.action.mockResolvedValue({ available: true, flightNo: "BA432", status: "Delayed", departure: {}, arrival: {} });
  const node = await mount(); await act(async () => change(node.querySelector("input")!, "BA432"));
  await act(async () => { check(node).click(); await Promise.resolve(); });
  expect(node.textContent).toContain("Delayed");
  state.data = undefined; state.error = "Vault sign-in required."; await refresh();
  expect(node.querySelector("input")).toBeNull();
  state.data = []; state.error = undefined; await refresh();
  expect(node.querySelector("input")!.value).toBe(""); expect(node.textContent).not.toContain("Delayed");
});
