import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("travel provider action authorization", () => {
  it("rejects all anonymous provider actions before any external request", async () => {
    const fetch = vi.fn(() => { throw new Error("External requests forbidden in fixture"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    const tripId = await c.run(async (ctx) => ctx.db.insert("trips", { title: "Fixture", createdAt: 1 }));
    const date = { checkIn: "2030-01-01", checkOut: "2030-01-02" };
    const calls = [
      [api.travelActions.planTrip, { prompt: "Fixture", operationId: "synthetic-operation-0001" }], [api.travelActions.enrichTripPlaces, { tripId }],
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
      [api.renderActions.providerDealsLive, { providerKey: "fixture", provider: "Fixture", city: "Fixture" }],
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
    vi.stubEnv("RENDER_URL", "");
    vi.stubEnv("RENDER_TOKEN", "");
    const rootToken = "q".repeat(40);
    vi.stubEnv("VAULT_ROOT_TOKEN", rootToken);
    vi.stubEnv("VAULT_ACCESS_TOKEN", rootToken);
    const c = convexTest(schema, modules);
    const reader = "r".repeat(40), revoked = "v".repeat(40), wildcard = "z".repeat(40), dataWriter = "d".repeat(40), travelReader = "t".repeat(40), travelWriter = "w".repeat(40), combinedWriter = "c".repeat(40);
    await c.run(async (ctx) => {
      for (const [name, token, services, canWrite, active] of [["reader", reader, ["project-hub-data"], false, true], ["revoked", revoked, ["project-hub-travel-actions"], true, false], ["wildcard", wildcard, ["*"], true, true], ["data-writer", dataWriter, ["project-hub-data"], true, true], ["travel-reader", travelReader, ["project-hub-travel-actions"], false, true], ["travel-writer", travelWriter, ["project-hub-travel-actions"], true, true], ["combined-writer", combinedWriter, ["project-hub-travel-actions", "project-hub-data"], true, true]] as const) {
        await ctx.db.insert("vaultClients", { name, token, services: [...services], canWrite, active, createdAt: 1, updatedAt: 1 });
      }
    });
    for (const vaultToken of [reader, revoked, wildcard, dataWriter, travelReader, "invalid"]) {
      await expect(c.action(api.travelActions.planTrip, { prompt: "Fixture", operationId: "synthetic-operation-0001", vaultToken })).rejects.toThrow("Vault authentication required");
    }
    await expect(c.action(api.travelActions.planTrip, { prompt: "Fixture", operationId: "synthetic-operation-0001", vaultToken: reader, vaultSession: createVaultSession() })).rejects.toThrow("exactly one");
    await expect(c.action(api.travelActions.planTrip, { prompt: "Fixture", operationId: "synthetic-operation-0001", vaultToken: travelWriter })).rejects.toThrow("Vault authentication required");
    await expect(c.action(api.travelActions.planTrip, { prompt: "Fixture", operationId: "synthetic-operation-0001", vaultToken: combinedWriter })).rejects.toThrow("ANTHROPIC_API_KEY is not configured");
    expect(await c.action(api.renderActions.providerDealsLive, { providerKey: "fixture", provider: "Fixture", city: "Fixture", vaultToken: travelWriter })).toMatchObject({ available: false, reason: "render-service not configured" });
  });

  it("preflights data permission before a paid-capable planner call", async () => {
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const fetch = vi.fn(() => { throw new Error("External requests forbidden in fixture"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules), vaultToken = "w".repeat(40);
    await c.run(async (ctx) => {
      await ctx.db.insert("vaultClients", { name: "travel-only", token: vaultToken, services: ["project-hub-travel-actions"], canWrite: true, active: true, createdAt: 1, updatedAt: 1 });
      await ctx.db.insert("secrets", { service: "anthropic", keyName: "ANTHROPIC_API_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] });
    });
    await expect(c.action(api.travelActions.planTrip, { prompt: "Fixture", operationId: "synthetic-operation-0001", vaultToken })).rejects.toThrow("Vault authentication required");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not repeat a paid planner request when its response is lost", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const fetch = vi.fn(async () => { throw new Error("Synthetic response lost"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "anthropic", keyName: "ANTHROPIC_API_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] }));
    await expect(c.action(api.travelActions.planTrip, { prompt: "Fixture", operationId: "synthetic-operation-0001", vaultSession })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not resend an unresolved planner operation on a repeated invocation", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const fetch = vi.fn(async () => { throw new Error("Synthetic response lost"); });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const secretId = await c.run(async (ctx) => ctx.db.insert("secrets", { service: "anthropic", keyName: "ANTHROPIC_API_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] }));
    const args = { prompt: "Fixture", operationId: "synthetic-operation-0001", vaultSession };
    await expect(c.action(api.travelActions.planTrip, args)).rejects.toThrow("Planner response could not be confirmed");
    await c.run(async (ctx) => ctx.db.delete(secretId));
    await expect(c.action(api.travelActions.planTrip, args)).rejects.toThrow("unresolved");
    await expect(c.action(api.travelActions.planTrip, { ...args, prompt: "Different request" })).rejects.toThrow("different request");
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(c.query(api.trips.getPlannerDraftByOperation, { operationId: args.operationId })).rejects.toThrow("Vault authentication required");
    const draft = await c.query(api.trips.getPlannerDraftByOperation, { operationId: args.operationId, vaultSession });
    expect(draft).toMatchObject({ operationId: args.operationId, state: "pending" });
    expect(draft).not.toHaveProperty("requestFingerprint");
  });

  it("claims an operation once while a concurrent request is in flight", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    let started!: () => void, release!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fetch = vi.fn(async () => {
      started();
      await gate;
      return Response.json({ content: [{ type: "tool_use", name: "emit_itinerary", input: { destCity: "Fixture", days: [] } }] });
    });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "anthropic", keyName: "ANTHROPIC_API_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] }));
    const args = { prompt: "Fixture", operationId: "synthetic-operation-0002", vaultSession };
    const first = c.action(api.travelActions.planTrip, args);
    await entered;
    await expect(c.action(api.travelActions.planTrip, args)).rejects.toThrow("unresolved");
    release();
    const result = await first;
    expect(await c.action(api.travelActions.planTrip, args)).toEqual(result);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await c.query(api.trips.list, { vaultSession })).toHaveLength(1);
    await c.finishAllScheduledFunctions(() => vi.runAllTimers());
  });

  it("recovers an existing planner operation without a provider key and never claims a new one without it", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const fetch = vi.fn(async () => Response.json({ content: [{ type: "tool_use", name: "emit_itinerary", input: { destCity: "Fixture", days: [] } }] }));
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const secretId = await c.run(async (ctx) => ctx.db.insert("secrets", { service: "anthropic", keyName: "ANTHROPIC_API_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] }));
    const args = { prompt: "Fixture", operationId: "synthetic-operation-0003", vaultSession };
    const result = await c.action(api.travelActions.planTrip, args);
    await c.run(async (ctx) => ctx.db.delete(secretId));
    await expect(c.action(api.travelActions.planTrip, args)).resolves.toEqual(result);
    await expect(c.action(api.travelActions.planTrip, { ...args, prompt: "Different request" })).rejects.toThrow("different request");
    await expect(c.action(api.travelActions.planTrip, { ...args, vaultSession: undefined })).rejects.toThrow("Vault authentication required");
    const freshArgs = { ...args, operationId: "synthetic-operation-0004" };
    await expect(c.action(api.travelActions.planTrip, freshArgs)).rejects.toThrow("ANTHROPIC_API_KEY is not configured");
    expect(await c.query(api.trips.getPlannerDraftByOperation, { operationId: freshArgs.operationId, vaultSession })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "anthropic", keyName: "ANTHROPIC_API_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] }));
    expect(await c.action(api.travelActions.planTrip, freshArgs)).toHaveProperty("tripId");
    expect(fetch).toHaveBeenCalledTimes(2);
    await c.finishAllScheduledFunctions(() => vi.runAllTimers());
  });

  it("preserves a concurrent itinerary edit made while the planner is running", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const vaultSession = createVaultSession(), c = convexTest(schema, modules);
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "anthropic", keyName: "ANTHROPIC_API_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] }));
    const fetch = vi.fn(async () => {
      await c.mutation(api.trips.replaceItinerary, { tripId, vaultSession, expectedItineraryVersion: (await c.query(api.trips.getItineraryVersion, { tripId, vaultSession }))!, days: [{ dayIndex: 0, items: [{ kind: "place", title: "Concurrent edit" }] }] });
      return Response.json({ content: [{ type: "tool_use", name: "emit_itinerary", input: { destCity: "Fixture", days: [{ dayIndex: 0, items: [{ kind: "place", title: "Generated plan" }] }] } }] });
    });
    vi.stubGlobal("fetch", fetch);
    await expect(c.action(api.travelActions.planTrip, { prompt: "Fixture", operationId: "synthetic-operation-0001", tripId, vaultSession })).rejects.toThrow("Trip changed during planning");
    expect(fetch).toHaveBeenCalledTimes(1);
    const trip = await c.query(api.trips.getFull, { tripId, vaultSession });
    expect(trip?.items.map((item) => item.title)).toContain("Concurrent edit");
    const drafts = await c.query(api.trips.listPlannerDrafts, { tripId, vaultSession });
    expect(drafts).toMatchObject([{ state: "conflict", days: [{ items: [{ title: "Generated plan" }] }] }]);
    await c.finishAllScheduledFunctions(() => vi.runAllTimers());
  });

  it("retains the generated plan when authorization expires before apply", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const vaultSession = createVaultSession(), c = convexTest(schema, modules);
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "anthropic", keyName: "ANTHROPIC_API_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] }));
    vi.stubGlobal("fetch", vi.fn(async () => {
      vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "t".repeat(48));
      return Response.json({ content: [{ type: "tool_use", name: "emit_itinerary", input: { destCity: "Fixture", days: [{ dayIndex: 0, items: [{ kind: "place", title: "Generated plan" }] }] } }] });
    }));
    await expect(c.action(api.travelActions.planTrip, { prompt: "Fixture", operationId: "synthetic-operation-0001", tripId, vaultSession })).rejects.toThrow("Vault authentication required");
    const freshSession = createVaultSession();
    const drafts = await c.query(api.trips.listPlannerDrafts, { tripId, vaultSession: freshSession });
    expect(drafts).toMatchObject([{ state: "ready", days: [{ items: [{ title: "Generated plan" }] }] }]);
    expect((await c.query(api.trips.getFull, { tripId, vaultSession: freshSession }))?.items).toEqual([]);
  });

  it("retains a new-trip plan when authorization expires before creation", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const vaultSession = createVaultSession(), c = convexTest(schema, modules);
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "anthropic", keyName: "ANTHROPIC_API_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] }));
    vi.stubGlobal("fetch", vi.fn(async () => {
      vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "t".repeat(48));
      return Response.json({ content: [{ type: "tool_use", name: "emit_itinerary", input: { destCity: "Fixture", days: [{ dayIndex: 0, items: [{ kind: "place", title: "Generated plan" }] }] } }] });
    }));
    await expect(c.action(api.travelActions.planTrip, { prompt: "Fixture", operationId: "synthetic-operation-0001", vaultSession })).rejects.toThrow("Vault authentication required");
    const freshSession = createVaultSession();
    expect(await c.query(api.trips.list, { vaultSession: freshSession })).toEqual([]);
    expect(await c.run(async (ctx) => ctx.db.query("plannerDrafts").collect())).toHaveLength(1);
    const drafts = await c.query(api.trips.listNewPlannerDrafts, { vaultSession: freshSession });
    expect(drafts).toMatchObject([{ state: "ready", days: [{ items: [{ title: "Generated plan" }] }], newTrip: { destCity: "Fixture" } }]);
  });

  it("saves an owner-authorized synthetic plan and schedules enrichment without storing the session", async () => {
    vi.useFakeTimers();
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const vaultSession = createVaultSession();
    const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(JSON.stringify(init)).not.toContain(vaultSession);
      return Response.json({ content: [{ type: "tool_use", name: "emit_itinerary", input: { destCity: "Fixture", days: [{ dayIndex: 0, items: [{ kind: "place", title: "Fixture place" }] }] } }] });
    });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "anthropic", keyName: "ANTHROPIC_API_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] }));
    const { tripId } = await c.action(api.travelActions.planTrip, { prompt: "Fixture", operationId: "synthetic-operation-0001", vaultSession });
    expect(await c.action(api.travelActions.planTrip, { prompt: "Fixture", operationId: "synthetic-operation-0001", vaultSession })).toEqual({ tripId });
    const trip = await c.query(api.trips.getFull, { tripId, vaultSession });
    expect(trip?.trip.destCity).toBe("Fixture");
    expect(trip?.items).toHaveLength(1);
    expect(JSON.stringify(trip)).not.toContain(vaultSession);
    const jobs = await c.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs).toHaveLength(1);
    expect(JSON.stringify(jobs)).not.toContain(vaultSession);
    await c.finishAllScheduledFunctions(() => vi.runAllTimers());
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("saves a synthetic booking through the authorized action-to-data path", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const vaultSession = createVaultSession();
    const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(JSON.stringify(init)).not.toContain(vaultSession);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ kind: "hotel", name: "Fixture hotel", priceGbp: 12 }) } }] });
    });
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules);
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "openrouter", keyName: "OPENROUTER_API_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] }));
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    expect((await c.action(api.travelActions.ingestBookingEmail, { tripId, text: "Synthetic email", vaultSession })).ok).toBe(true);
    const stays = await c.query(api.tripExtras.listStays, { tripId, vaultSession });
    expect(stays).toHaveLength(1);
    expect(stays[0]).toMatchObject({ name: "Fixture hotel", priceGbp: 12, locked: true });
    expect(JSON.stringify(stays)).not.toContain(vaultSession);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("preserves internal scheduled enrichment without an owner credential", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const fetch = vi.fn(async () => Response.json({ status: "ZERO_RESULTS", candidates: [] }));
    vi.stubGlobal("fetch", fetch);
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    await c.run(async (ctx) => ctx.db.insert("secrets", { service: "google", keyName: "GOOGLE_PLACES_API_KEY", value: "fixture-key", scopes: [], aliases: [], sourceFiles: [] }));
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", destCity: "Fixture city", vaultSession });
    const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
    await c.mutation(api.trips.addItem, { tripId, dayId, title: "Fixture place", kind: "place", vaultSession });
    expect((await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId })).enriched).toBe(1);
    expect((await c.query(api.trips.getFull, { tripId, vaultSession }))?.items[0].link).toContain("google.com/maps/search");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
