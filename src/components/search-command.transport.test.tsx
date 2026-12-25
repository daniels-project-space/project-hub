// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ locked: false, access: "ready", values: {} as Record<string, unknown> }));
vi.mock("@/lib/hub-react", async () => {
  const { getFunctionName } = await import("convex/server");
  return { useHubQuery: (ref: Parameters<typeof getFunctionName>[0]) => state.locked
    ? { data: undefined, error: "Vault sign-in required." }
    : { data: state.values[getFunctionName(ref)], error: undefined } };
});
vi.mock("@/lib/todos-client", () => ({ useTodos: () => ({ todos: [{ _id: "todo", text: "Synthetic private todo", done: false }], access: state.access }) }));
vi.mock("@/components/settings-provider", () => ({ useSettings: () => ({ get: (_key: string, fallback: string) => fallback }) }));
vi.mock("@/components/settings-panel", () => ({ SettingsPanel: () => null }));
vi.mock("@/components/weather-chip", () => ({ WeatherChip: () => null }));
import { TopBar } from "./top-bar";
import { CommandCenter } from "./command-center";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(() => { if (root) act(() => root?.unmount()); root = undefined; state.locked = false; state.access = "ready"; state.values = {}; document.body.innerHTML = ""; });
async function mount(node: React.ReactNode) {
  const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => { root!.render(node); }); return container;
}
function fixture() {
  state.values = {
    "projects:list": [{ _id: "project", name: "Synthetic private project" }], "notes:list": [], "events:list": [],
    "hunts:list": [], "alerts:list": [], "wealth:getWealth": { totalGBP: 12345, currentTotalGBP: 12345, assetCount: 1 },
  };
}

it("keeps search useful while preventing retained private todos or results after sign-out", async () => {
  fixture(); const container = await mount(<TopBar />);
  const search = container.querySelector<HTMLInputElement>('input[placeholder="Search..."]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Synthetic private");
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 150));
  });
  expect(container.textContent).toContain("Synthetic private project");
  expect(container.textContent).toContain("Synthetic private todo");
  state.values = {};
  await act(async () => { root!.render(<TopBar />); });
  expect(container.textContent).toContain("Loading private search data");
  expect(container.textContent).not.toContain("Synthetic private todo");
  fixture();
  await act(async () => { root!.render(<TopBar />); });
  state.locked = true;
  await act(async () => { root!.render(<TopBar />); });
  expect(container.textContent).toContain("Vault sign-in required.");
  expect(container.textContent).not.toContain("Synthetic private project");
  expect(container.textContent).not.toContain("Synthetic private todo");
});

it("does not present zero wealth, todos or empty events as real data when locked", async () => {
  fixture(); const container = await mount(<CommandCenter />);
  expect(container.textContent).toContain("£12.3k");
  state.locked = true;
  await act(async () => { root!.render(<CommandCenter />); });
  expect(container.textContent).toContain("Vault sign-in required.");
  expect(container.textContent).toContain("Upcoming events unavailable");
  expect(container.textContent).not.toContain("£12.3k");
  expect(container.textContent).not.toContain("No upcoming events");
});
