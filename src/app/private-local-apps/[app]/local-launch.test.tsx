// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { LocalLaunch } from "./local-launch";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("private local launch", () => {
  it("requires fresh explicit confirmation and removes the link when revoked", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<LocalLaunch name="YouTube Automation" launchUrl="http://127.0.0.1:39362/" />));
    expect(container.querySelector("a")).toBeNull();
    const checkbox = container.querySelector("input")!;
    act(() => checkbox.click());
    expect(container.querySelector("a")?.getAttribute("href")).toBe("http://127.0.0.1:39362/");
    expect(container.textContent).toContain("not a connection check");
    act(() => checkbox.click());
    expect(container.querySelector("a")).toBeNull();
    act(() => root.unmount()); container.remove();
  });
});
