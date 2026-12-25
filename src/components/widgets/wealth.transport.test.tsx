// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ locked: false, historyFailed: false, upsert: vi.fn(), mutation: vi.fn(), action: vi.fn() }));
vi.mock("convex/react", () => ({ useQuery: () => { throw new Error("Direct query used"); }, useMutation: () => { throw new Error("Direct mutation used"); }, useAction: () => { throw new Error("Direct action used"); } }));
vi.mock("@/components/settings-provider", () => ({ useSettings: () => ({ get: (_key: string, value: unknown) => value, set: vi.fn() }) }));
vi.mock("@/lib/hub-react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useHubQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
      if (state.locked) return { data: undefined, error: "Vault sign-in required." };
      const name = getFunctionName(ref);
      if (state.historyFailed && name === "wealth:getHistory") return { data: undefined, error: "History unavailable." };
      if (name === "wealth:getWealth") return { data: { totalGBP: 100, currentTotalGBP: 100, byCategory: {}, live: null } };
      if (name === "wealth:getSavingsCheckin") return { data: { due: false, target: null, savingsGbp: null } };
      if (name === "wealth:getRentalRevenue") return { data: null };
      return { data: [] };
    },
    useHubMutation: (ref: Parameters<typeof getFunctionName>[0]) => getFunctionName(ref) === "wealth:upsertAsset" ? state.upsert : state.mutation,
    useHubAction: () => state.action,
  };
});
import { WealthWidget } from "./wealth-widget";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
async function mount() { const node = document.createElement("div"); document.body.append(node); await act(async () => { root = createRoot(node); root.render(<WealthWidget />); }); return node; }
function change(input: HTMLInputElement, value: string) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.locked = false; state.historyFailed = false; state.upsert.mockReset(); state.mutation.mockReset(); state.action.mockReset(); document.body.innerHTML = ""; });
it("does not show a zero balance or permit editing when financial reads are locked", async () => {
  state.locked = true;
  const node = await mount();
  expect(node.textContent).toContain("Vault sign-in required");
  expect(node.textContent).not.toContain("£0.00");
  expect(node.querySelector<HTMLButtonElement>('button[aria-label="Edit assets"]')?.disabled).toBe(true);
  expect(node.querySelector<HTMLButtonElement>('button[aria-label="History"]')?.disabled).toBe(true);
});
it("keeps an uncertain asset creation draft and prevents an immediate duplicate", async () => {
  state.upsert.mockRejectedValue(new Error("lost response"));
  const node = await mount();
  await act(async () => { node.querySelector<HTMLButtonElement>('button[aria-label="Edit assets"]')!.click(); });
  const label = document.querySelector<HTMLInputElement>('input[placeholder="Label (e.g. AAPL, House)"]')!;
  await act(async () => { change(label, "Synthetic property"); });
  const save = [...document.querySelectorAll("button")].find(button => button.textContent?.trim() === "Save asset")!;
  await act(async () => { save.click(); await Promise.resolve(); });
  expect(label.value).toBe("Synthetic property");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
  expect(save.disabled).toBe(true);
  expect(state.upsert).toHaveBeenCalledTimes(1);
});

it("does not show a fabricated zero change when history is unavailable", async () => {
  state.historyFailed = true;
  const node = await mount();
  expect(node.textContent).toContain("Some financial data could not be loaded");
  expect(node.textContent).not.toContain("+£0.00");
});
it("hides an open asset editor when financial access is lost", async () => {
  const node = await mount();
  await act(async () => { node.querySelector<HTMLButtonElement>('button[aria-label="Edit assets"]')!.click(); });
  expect(document.querySelector('input[placeholder="Label (e.g. AAPL, House)"]')).not.toBeNull();
  state.locked = true;
  await act(async () => { root!.render(<WealthWidget />); });
  expect(document.querySelector('input[placeholder="Label (e.g. AAPL, House)"]')).toBeNull();
  expect(node.textContent).toContain("Vault sign-in required");
});
it("reports a partial refresh instead of implying every value was updated", async () => {
  state.action.mockResolvedValue({ crypto: { updated: 1, errors: [] }, prices: { updated: 1, errors: ["synthetic failure"] } });
  const node = await mount();
  await act(async () => { node.querySelector<HTMLButtonElement>('button[aria-label="Edit assets"]')!.click(); });
  const refresh = [...document.querySelectorAll("button")].find(button => button.textContent?.includes("Refresh prices now"))!;
  await act(async () => { refresh.click(); await Promise.resolve(); });
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Some values could not be refreshed");
});
