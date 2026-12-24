import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
const secret = "fixture-provider-secret-123";
const dates = { checkIn: "2030-01-01", checkOut: "2030-01-02" };
const calls = [
  ["hotel search", api.travelActions.searchStays, { query: "Fixture", ...dates }],
  ["hotel lookup", api.travelActions.resolveStayByName, { name: "Fixture", city: "Fixture", ...dates }],
  ["hotel offers", api.travelActions.resolveStayOffers, { propertyToken: "fixture", query: "Fixture", ...dates }],
  ["ground fares", api.travelActions.groundFares, { from: "A", to: "B", kind: "ground" }],
  ["provider deals", api.travelActions.providerDeals, { city: "Fixture", domain: "example.invalid", provider: "Fixture" }],
  ["flight search", api.travelActions.searchFlights, { origin: "AAA", destination: "BBB", outboundDate: "2030-01-01" }],
] as const;

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("travel provider error confidentiality", () => {
  it.each(["network", "provider response", "invalid response"])("does not disclose planner details on a %s failure or resend an unresolved request", async (failure) => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const fetch = vi.fn(async () => {
      if (failure === "network") throw new Error(`synthetic planner network failure ${secret}`);
      if (failure === "provider response") return new Response(`synthetic provider body ${secret}`, { status: 502 });
      return new Response(`not-json ${secret}`, { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "anthropic", keyName: "ANTHROPIC_API_KEY", value: secret, scopes: [], aliases: [], sourceFiles: [] }));
    const args = { prompt: "Fixture", operationId: "synthetic-planner-error-0001", vaultSession };
    let message = "";
    try { await c.action(api.travelActions.planTrip, args); } catch (error) { message = String(error); }
    expect(message).toMatch(/planner.*(confirm|review)/i);
    expect(message).not.toContain(secret);
    await expect(c.action(api.travelActions.planTrip, args)).rejects.toThrow("unresolved");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(calls)("does not disclose the key in %s network failures", async (_label, fn, args) => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => { throw new Error(`synthetic failure ${input}`); }));
    const c = convexTest(schema, modules);
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "serpapi", keyName: "SERPAPI_KEY", value: secret, scopes: [], aliases: [], sourceFiles: [] }));
    const result = await c.action(fn as never, { ...args, vaultSession: createVaultSession() } as never);
    expect(result).toMatchObject({ available: false });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it.each(calls.filter(([label]) => label !== "hotel lookup"))("does not disclose the key in %s provider errors", async (_label, fn, args) => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: `synthetic provider error ${secret}` })));
    const c = convexTest(schema, modules);
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "serpapi", keyName: "SERPAPI_KEY", value: secret, scopes: [], aliases: [], sourceFiles: [] }));
    const result = await c.action(fn as never, { ...args, vaultSession: createVaultSession() } as never);
    expect(result).toMatchObject({ available: false });
    expect(JSON.stringify(result)).not.toContain(secret);
  });
});
