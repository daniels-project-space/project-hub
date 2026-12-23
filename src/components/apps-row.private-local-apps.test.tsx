import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/settings-provider", () => ({
  useSettings: () => ({
    get: (_key: string, fallback: unknown) => fallback,
    set: () => undefined,
  }),
}));

import { AppsRow } from "./apps-row";

describe("private YouTube apps in the Project Hub carousel", () => {
  it("renders distinct Hub access links without exposing VPS loopback destinations", () => {
    const html = renderToStaticMarkup(<AppsRow />);

    expect(html).toContain('href="/private-local-apps/automation"');
    expect(html).toContain('href="/private-local-apps/studio-workshop"');
    expect(html).toContain("YouTube Automation (private)");
    expect(html).toContain("YouTube Studio AI (private)");
    expect(html).not.toContain("127.0.0.1");
  });
});
