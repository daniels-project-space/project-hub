import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { APPS } from "./apps";
import { getAppIcon } from "./app-icons";
import { privateLocalApp } from "./private-local-apps";
import { AppTile } from "@/components/app-tile";
import PrivateLocalAppPage from "@/app/private-local-apps/[app]/page";

describe("private local application entries", () => {
  it("preserves the hosted app and gives each private app a distinct non-launch destination", () => {
    const hosted = APPS.find(app => app.slug === "youtube-studio-ai")!;
    const automation = APPS.find(app => app.slug === "youtube-automation-private")!;
    const workshop = APPS.find(app => app.slug === "youtube-studio-workshop-private")!;
    expect(hosted.vercelUrl).toBe("https://youtube-studio-ai.vercel.app");
    expect(hosted.name).toBe("YouTube Studio AI (hosted legacy)");
    expect(workshop.name).toBe("YouTube Studio AI (private)");
    expect([automation.status, workshop.status]).toEqual(["wip", "wip"]);
    expect(automation.accessInfoUrl).not.toBe(workshop.accessInfoUrl);
    expect(automation.vercelUrl).toBeUndefined(); expect(workshop.vercelUrl).toBeUndefined();
    expect(renderToStaticMarkup(getAppIcon(automation.slug))).not.toEqual(renderToStaticMarkup(getAppIcon(workshop.slug)));
    for (const app of [automation, workshop]) {
      const html = renderToStaticMarkup(<AppTile app={app} />);
      expect(html).toContain(`href="${app.accessInfoUrl}"`);
      expect(html).toContain(`View access details for ${app.name}`);
      expect(html).not.toContain("127.0.0.1");
    }
  });
  it("renders scoped information without a loopback launch link", async () => {
    expect(privateLocalApp("__proto__")).toBeUndefined();
    expect(privateLocalApp("unknown")).toBeUndefined();
    for (const key of ["automation", "studio-workshop"] as const) {
      const html = renderToStaticMarkup(await PrivateLocalAppPage({ params: Promise.resolve({ app: key }) }));
      expect(html).toContain(privateLocalApp(key)!.name);
      expect(html).toContain("Private access not verified");
      expect(html).toContain(privateLocalApp(key)!.web);
      expect(html).not.toMatch(/href="https?:\/\/127\.0\.0\.1/);
    }
  });
});
