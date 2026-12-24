import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("wealth refresh authorization", () => {
  it("rejects anonymous public refresh before contacting a provider", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const fetch = vi.fn(() => { throw new Error("External requests forbidden in fixture"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    await expect(c.action(api.wealthActions.refreshCrypto, {})).rejects.toThrow("Vault authentication required");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects the aggregate refresh entry point before contacting a provider", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const fetch = vi.fn(() => { throw new Error("External requests forbidden in fixture"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    await expect(c.action(api.wealthActions.refreshAll, {})).rejects.toThrow("Vault authentication required");
    expect(fetch).not.toHaveBeenCalled();
  });
});
