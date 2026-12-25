// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  events: [] as Array<Record<string, unknown>>, expenses: [] as Array<Record<string, unknown>>,
  queryError: undefined as string | undefined,
  createEvent: vi.fn(), updateEvent: vi.fn(), removeEvent: vi.fn(),
  addExpense: vi.fn(), updateExpense: vi.fn(), removeExpense: vi.fn(),
}));
vi.mock("@/lib/hub-react", async () => {
  const { getFunctionName } = await import("convex/server");
  const mutations: Record<string, unknown> = {
    "events:create": state.createEvent, "events:update": state.updateEvent, "events:remove": state.removeEvent,
    "expenses:add": state.addExpense, "expenses:update": state.updateExpense, "expenses:remove": state.removeExpense,
  };
  return {
    useHubQuery: (ref: Parameters<typeof getFunctionName>[0]) => ({ data: state.queryError ? undefined : getFunctionName(ref) === "events:list" ? state.events : state.expenses, error: state.queryError }),
    useHubMutation: (ref: Parameters<typeof getFunctionName>[0]) => mutations[getFunctionName(ref)],
  };
});
import { CalendarWidget } from "./calendar-widget";
import { ExpensesWidget } from "./expenses-widget";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
const text = (element: Element) => element.textContent?.trim() ?? "";
function button(label: string, scope: ParentNode = document): HTMLButtonElement {
  const result = [...scope.querySelectorAll("button")].find(item => text(item) === label);
  if (!result) throw new Error(`Missing button ${label}`);
  return result;
}
function input(element: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}
async function mount(node: React.ReactNode) {
  const container = document.createElement("div"); document.body.append(container);
  await act(async () => { root = createRoot(container); root.render(node); });
  return container;
}
afterEach(() => {
  if (root) act(() => root?.unmount()); root = undefined;
  state.events = []; state.expenses = []; state.queryError = undefined;
  for (const fn of [state.createEvent, state.updateEvent, state.removeEvent, state.addExpense, state.updateExpense, state.removeExpense]) fn.mockReset();
  document.body.innerHTML = "";
});

describe("calendar and expense transport recovery", () => {
  it("keeps an expense draft and its original revision when another tab updates it", async () => {
    state.expenses = [{ _id: "expense-fixture", name: "Original", amountGBP: 12, createdAt: 1, revision: 3 }];
    state.updateExpense.mockRejectedValue(new Error("synthetic conflict"));
    const container = await mount(<ExpensesWidget />);
    await act(async () => { button("Original", container).click(); });
    const editor = container.querySelector<HTMLInputElement>("li input")!;
    await act(async () => { input(editor, "My draft"); });
    state.expenses = [{ _id: "expense-fixture", name: "Newer", amountGBP: 12, createdAt: 1, revision: 4 }];
    await act(async () => { root!.render(<ExpensesWidget />); });
    expect(container.querySelector<HTMLInputElement>("li input")?.value).toBe("My draft");
    await act(async () => { editor.blur(); await Promise.resolve(); });
    expect(state.updateExpense).toHaveBeenCalledWith({ id: "expense-fixture", expectedRevision: 3, name: "My draft" });
    expect(container.textContent).toContain("My draft");
  });

  it("keeps a calendar form and reports uncertainty without repeating an in-flight create", async () => {
    let reject!: (error: Error) => void;
    state.createEvent.mockReturnValue(new Promise((_, fail) => { reject = fail; }));
    await mount(<CalendarWidget />);
    await act(async () => { button("Add event").click(); });
    const title = document.querySelector<HTMLInputElement>('input[placeholder="Event title"]')!;
    await act(async () => { input(title, "Synthetic meeting"); });
    await act(async () => { button("Save").click(); title.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(state.createEvent).toHaveBeenCalledTimes(1);
    expect(title.closest("fieldset")?.disabled).toBe(true);
    await act(async () => { reject(new Error("synthetic response lost")); await Promise.resolve(); });
    expect(document.querySelector<HTMLInputElement>('input[placeholder="Event title"]')?.value).toBe("Synthetic meeting");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
  });

  it("keeps expense inputs on an uncertain add and reports failure without retrying", async () => {
    state.addExpense.mockRejectedValueOnce(new Error("synthetic response lost"));
    await mount(<ExpensesWidget />);
    const name = document.querySelector<HTMLInputElement>('input[placeholder="Subscription name"]')!;
    const amount = document.querySelector<HTMLInputElement>('input[placeholder="0.00"]')!;
    await act(async () => { input(name, "Synthetic subscription"); input(amount, "12.50"); });
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="Add expense"]')!.click(); await Promise.resolve(); });
    expect(name.value).toBe("Synthetic subscription");
    expect(amount.value).toBe("12.50");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
    expect(state.addExpense).toHaveBeenCalledTimes(1);
  });

  it("retains an event edit and reports an uncertain delete", async () => {
    state.events = [{ _id: "event-fixture", title: "Synthetic meeting", start: Date.now() + 86_400_000, allDay: false, color: "brass" }];
    state.updateEvent.mockRejectedValueOnce(new Error("synthetic response lost"));
    state.removeEvent.mockRejectedValueOnce(new Error("synthetic response lost"));
    const container = await mount(<CalendarWidget />);
    const event = [...container.querySelectorAll("button")].find(item => text(item).includes("Synthetic meeting"));
    expect(event).toBeDefined();
    await act(async () => { event!.click(); });
    const title = document.querySelector<HTMLInputElement>('input[placeholder="Event title"]')!;
    await act(async () => { input(title, "Changed meeting"); });
    await act(async () => { button("Save").click(); await Promise.resolve(); });
    expect(document.querySelector<HTMLInputElement>('input[placeholder="Event title"]')?.value).toBe("Changed meeting");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
    await act(async () => { button("Delete").click(); await Promise.resolve(); });
    expect(document.querySelector<HTMLInputElement>('input[placeholder="Event title"]')?.value).toBe("Changed meeting");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
    expect(state.updateEvent).toHaveBeenCalledTimes(1);
    expect(state.removeEvent).toHaveBeenCalledTimes(1);
  });

  it("retains uncertain expense edits in compact and expanded views", async () => {
    state.expenses = [{ _id: "expense-fixture", name: "Synthetic subscription", amountGBP: 12.5, createdAt: 1 }];
    state.updateExpense.mockRejectedValue(new Error("synthetic response lost"));
    const container = await mount(<ExpensesWidget />);
    await act(async () => { button("Synthetic subscription", container).click(); });
    const compactInput = container.querySelector<HTMLInputElement>("li input")!;
    await act(async () => { input(compactInput, "Compact draft"); compactInput.blur(); await Promise.resolve(); });
    expect(container.textContent).toContain("Compact draft");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Expand expenses"]')!.click(); });
    const dialog = document.querySelector('[role="dialog"]')!;
    await act(async () => { button("Synthetic subscription", dialog).click(); });
    const expandedInput = dialog.querySelector<HTMLInputElement>("li input")!;
    await act(async () => { input(expandedInput, "Expanded draft"); expandedInput.blur(); await Promise.resolve(); });
    expect(dialog.textContent).toContain("Expanded draft");
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("could not be confirmed");
    expect(state.updateExpense).toHaveBeenCalledTimes(2);
  });

  it("does not present a zero total or enable writes when expense data is locked", async () => {
    state.queryError = "Vault sign-in required.";
    const container = await mount(<ExpensesWidget />);
    expect(container.textContent).toContain("Vault sign-in required.");
    expect(container.textContent).not.toContain("£0.00");
    expect(container.querySelector<HTMLInputElement>('input[placeholder="Subscription name"]')?.disabled).toBe(true);
  });

  it("does not present an empty calendar or allow opening it when calendar data is locked", async () => {
    state.queryError = "Vault sign-in required.";
    const container = await mount(<CalendarWidget />);
    expect(container.textContent).toContain("Vault sign-in required.");
    expect(container.textContent).not.toContain("No upcoming events");
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Open calendar"]')?.disabled).toBe(true);
  });
});
