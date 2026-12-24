import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("travel provider action authorization", () => {
  it("rejects all anonymous provider actions before any external request", async () => {
    const fetch = vi.fn(() => { throw new Error("External requests forbidden in fixture"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    const tripId = await c.run(async (ctx) => ctx.db.insert("trips", { title: "Fixture", createdAt: 1 }));
    const date = { checkIn: "2030-01-01", checkOut: "2030-01-02" };
    const calls = [
      [api.travelActions.planTrip, { prompt: "Fixture" }], [api.travelActions.enrichTripPlaces, { tripId }],
      [api.travelActions.routeLeg, { fromLat: 0, fromLng: 0, toLat: 1, toLng: 1, mode: "car" }],
      [api.travelActions.ppHotels, { city: "Fixture", ...date }], [api.travelActions.apifyHotels, { site: "fixture", city: "Fixture", ...date }],
      [api.travelActions.ingestBookingEmail, { tripId, text: "Fixture" }], [api.travelActions.searchStays, { query: "Fixture", ...date }],
      [api.travelActions.resolveStayByName, { name: "Fixture", city: "Fixture", ...date }],
      [api.travelActions.resolveStayOffers, { propertyToken: "fixture", query: "Fixture", ...date }],
      [api.travelActions.resolveStayLink, { propertyToken: "fixture", query: "Fixture", ...date }],
      [api.travelActions.groundFares, { from: "A", to: "B", kind: "ground" }],
      [api.travelActions.providerDeals, { city: "Fixture", domain: "example.invalid", provider: "Fixture" }],
      [api.travelActions.searchFlights, { origin: "AAA", destination: "BBB", outboundDate: "2030-01-01" }],
      [api.travelActions.flightStatus, { flightNo: "XX1" }],
    ] as const;
    for (const [fn, args] of calls) await expect(c.action(fn as never, args as never)).rejects.toThrow("Vault authentication required");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("permits an owner through the nested stay lookup without leaking the session to the provider", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const rootToken = "r".repeat(40);
    vi.stubEnv("VAULT_ROOT_TOKEN", rootToken);
    vi.stubEnv("VAULT_ACCESS_TOKEN", rootToken);
    const vaultSession = createVaultSession();
    const fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      expect(url.toString()).not.toContain(vaultSession);
      return Response.json(url.searchParams.has("property_token")
        ? { amenities: ["Fixture amenity"], prices: [{ source: "Fixture provider" }] }
        : { properties: [{ property_token: "fixture-property" }] });
    });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "serpapi", keyName: "SERPAPI_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] }));
    const result = await c.action(api.travelActions.resolveStayByName, { name: "Fixture", city: "Fixture", checkIn: "2030-01-01", checkOut: "2030-01-02", vaultSession });
    expect(result.available).toBe(true);
    expect(result.amenities).toEqual(["Fixture amenity"]);
    expect(result.offers[0].source).toBe("Fixture provider");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("requires write capability for provider calls and rejects wildcard-only and revoked clients", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const rootToken = "q".repeat(40);
    vi.stubEnv("VAULT_ROOT_TOKEN", rootToken);
    vi.stubEnv("VAULT_ACCESS_TOKEN", rootToken);
    const c = convexTest(schema, modules);
    const reader = "r".repeat(40), revoked = "v".repeat(40), wildcard = "z".repeat(40), dataWriter = "d".repeat(40), travelReader = "t".repeat(40), travelWriter = "w".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, services, canWrite, active] of [["reader", reader, ["project-hub-data"], false, true], ["revoked", revoked, ["project-hub-travel-actions"], true, false], ["wildcard", wildcard, ["*"], true, true], ["data-writer", dataWriter, ["project-hub-data"], true, true], ["travel-reader", travelReader, ["project-hub-travel-actions"], false, true], ["travel-writer", travelWriter, ["project-hub-travel-actions"], true, true]] as const) {
        await ctx.db.insert("vaultClients", { name, token, services: [...services], canWrite, active, createdAt: 1, updatedAt: 1 });
      }
    });
    for (const vaultToken of [reader, revoked, wildcard, dataWriter, travelReader, "invalid"]) {
      await expect(c.action(api.travelActions.planTrip, { prompt: "Fixture", vaultToken })).rejects.toThrow("Vault authentication required");
    }
    await expect(c.action(api.travelActions.planTrip, { prompt: "Fixture", vaultToken: reader, vaultSession: createVaultSession() })).rejects.toThrow("exactly one");
    await expect(c.action(api.travelActions.planTrip, { prompt: "Fixture", vaultToken: travelWriter })).rejects.toThrow("ANTHROPIC_API_KEY is not configured");
  });
});
