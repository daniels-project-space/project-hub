import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
const secret = "fixture-provider-secret-123";
const args = { providerKey: "fixture", provider: "Fixture", city: "Fixture" };

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("rendered travel deal errors", () => {
  it.each(["render response", "render network", "extraction network"])("does not expose provider details from %s", async (failure) => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes("openrouter")) throw new Error(`synthetic extraction ${secret}`);
      if (failure === "render network") throw new Error(`synthetic render ${secret}`);
      if (failure === "render response") return Response.json({ error: `synthetic response ${secret}` }, { status: 500 });
      return Response.json({ text: "Synthetic hotel page", anchors: [], images: [] });
    }));
    const c = convexTest(schema, modules);
    await c.run(async (ctx) => {
      for (const [service, keyName, value] of [
        ["renderservice", "RENDER_URL", "https://render.example.invalid"],
        ["renderservice", "RENDER_TOKEN", secret],
        ["openrouter", "OPENROUTER_API_KEY", secret],
      ]) await ctx.db.insert("secrets", { service, keyName, value, scopes: [], aliases: [], sourceFiles: [] });
    });
    const result = await c.action(api.renderActions.providerDealsLive, { ...args, vaultSession: createVaultSession() });
    expect(result).toMatchObject({ available: false });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
