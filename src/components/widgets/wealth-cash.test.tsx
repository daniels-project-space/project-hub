// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ setCash: vi.fn() }));
vi.mock("@/lib/hub-react", () => ({ useHubMutation: () => state.setCash }));
import { CashEditButton } from "./wealth-widget";
import type { Id } from "../../../convex/_generated/dataModel";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
async function mount(assets: Array<{ label: string; source: string; lastValueGBP: number | null }>) {
  const node = document.createElement("div"); document.body.append(node);
  const rows = assets.map((asset, index) => ({ ...asset, _id: `asset-${index}` as Id<"assets">, revision: 0 }));
  await act(async () => { root = createRoot(node); root.render(<CashEditButton cashAssets={rows} />); });
  return node;
}
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.setCash.mockReset(); document.body.innerHTML = ""; });
it("edits the specific Cash account rather than the aggregate or savings value", async () => {
  const node = await mount([{ label: "Savings (Revolut)", source: "manual", lastValueGBP: 1250 }, { label: "Cash", source: "manual", lastValueGBP: 75.42 }]);
  await act(async () => { node.querySelector("button")!.click(); });
  expect(node.querySelector("input")?.value).toBe("75.42");
  state.setCash.mockResolvedValue({});
  await act(async () => { node.querySelector('button[aria-label="Save cash value"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true })); await Promise.resolve(); });
  expect(state.setCash).toHaveBeenCalledWith({ valueGBP: 75.42, expectedTarget: { id: "asset-1", revision: 0 } });
});
it("starts a new Cash account at zero instead of using an unrelated savings total", async () => {
  const node = await mount([{ label: "Savings (Revolut)", source: "manual", lastValueGBP: 1250 }]);
  await act(async () => { node.querySelector("button")!.click(); });
  expect(node.querySelector("input")?.value).toBe("0");
});
it("disables the account editor when duplicate exact targets exist", async () => {
  const node = await mount([{ label: "Cash", source: "manual", lastValueGBP: 20 }, { label: "Cash", source: "manual", lastValueGBP: 30 }]);
  expect(node.querySelector("button")?.disabled).toBe(true);
});

it("preserves a Cash draft after an uncertain write", async () => {
  const node = await mount([{ label: "Cash", source: "manual", lastValueGBP: 75.42 }]);
  state.setCash.mockRejectedValue(new Error("lost response"));
  await act(async () => { node.querySelector("button")!.click(); });
  await act(async () => { node.querySelector<HTMLButtonElement>('button[aria-label="Save cash value"]')!.click(); await Promise.resolve(); });
  expect(node.querySelector("input")?.value).toBe("75.42");
  expect(node.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
  expect(state.setCash).toHaveBeenCalledTimes(1);
});

it("does not turn a blank or unpriced account into a zero-value save", async () => {
  const node = await mount([{ label: "Cash", source: "manual", lastValueGBP: null }]);
  await act(async () => { node.querySelector("button")!.click(); });
  expect(node.querySelector("input")?.value).toBe("");
  await act(async () => { node.querySelector<HTMLButtonElement>('button[aria-label="Save cash value"]')!.click(); });
  expect(state.setCash).not.toHaveBeenCalled();
  expect(node.querySelector('[role="alert"]')?.textContent).toContain("Enter a valid");
});

it("submits the version captured before another tab changes the account", async () => {
  const node = await mount([{ label: "Cash", source: "manual", lastValueGBP: 75.42 }]);
  state.setCash.mockRejectedValue(new Error("conflict"));
  await act(async () => { node.querySelector("button")!.click(); });
  await act(async () => { root!.render(<CashEditButton cashAssets={[{ _id: "asset-0" as Id<"assets">, revision: 1, label: "Cash", source: "manual", lastValueGBP: 200 }]} />); });
  await act(async () => { node.querySelector<HTMLButtonElement>('button[aria-label="Save cash value"]')!.click(); await Promise.resolve(); });
  expect(state.setCash).toHaveBeenCalledWith({ valueGBP: 75.42, expectedTarget: { id: "asset-0", revision: 0 } });
  expect(node.querySelector("input")?.value).toBe("75.42");
  expect(node.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
});
