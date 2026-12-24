import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";
import { ingestBookingEmail } from "./travelActions";

const modules = import.meta.glob("./**/*.*s");
const secret = "fixture-provider-secret-456";
const dates = { checkIn: "2030-01-01", checkOut: "2030-01-02" };
async function fixture() {
  vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
  vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
  vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
  const c = convexTest(schema, modules), vaultSession = createVaultSession();
  await c.run(async ctx => { for (const [service, keyName, value] of [
    ["google", "GOOGLE_PLACES_API_KEY", secret], ["ppbridge", "PP_BRIDGE_URL", "https://fixture.invalid"],
    ["ppbridge", "PP_BRIDGE_TOKEN", secret], ["apify", "APIFY_TOKEN", secret],
    ["openrouter", "OPENROUTER_API_KEY", secret], ["aerodatabox", "AERODATABOX_API_KEY", secret],
  ]) await ctx.db.insert("secrets", { service, keyName, value, scopes: [], aliases: [], sourceFiles: [] }); });
  return { c, vaultSession };
}
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
describe("remaining travel provider errors", () => {
  it.each(["route", "bridge", "apify", "booking", "flight"])("does not return credentials from %s network failures", async kind => {
    const { c, vaultSession } = await fixture();
    const tripId = await c.mutation(api.trips.create, { title: "Synthetic", vaultSession });
    vi.stubGlobal("fetch", vi.fn(async () => { throw Error(`fixture failure ${secret}`); }));
    const result = kind === "route" ? await c.action(api.travelActions.routeLeg, { fromLat: 0, fromLng: 0, toLat: 1, toLng: 1, mode: "car", vaultSession }) :
      kind === "bridge" ? await c.action(api.travelActions.ppHotels, { city: "Fixture", ...dates, vaultSession }) :
      kind === "apify" ? await c.action(api.travelActions.apifyHotels, { site: "expedia", city: "Fixture", ...dates, vaultSession }) :
      kind === "booking" ? await c.action(api.travelActions.ingestBookingEmail, { tripId, text: "Fixture", vaultSession }) :
      await c.action(api.travelActions.flightStatus, { flightNo: "XX1", vaultSession });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(result).toHaveProperty(kind === "booking" ? "ok" : "available", false);
    if (kind === "booking") expect("reason" in result ? result.reason : undefined).toMatch(/check.*itinerary.*retry/i);
  });
  it("does not return an untrusted directions status or flight status text", async () => {
    const { c, vaultSession } = await fixture();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ status: secret })).mockResolvedValueOnce(new Response("", { status: 502, statusText: secret })));
    const route = await c.action(api.travelActions.routeLeg, { fromLat: 0, fromLng: 0, toLat: 1, toLng: 1, mode: "car", vaultSession });
    const flight = await c.action(api.travelActions.flightStatus, { flightNo: "XX1", vaultSession });
    expect(JSON.stringify({ route, flight })).not.toContain(secret);
    expect(route.available).toBe(false); expect(flight.available).toBe(false);
  });
  it("retains recognized no-route status without returning arbitrary provider text", async () => {
    const { c, vaultSession } = await fixture();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "ZERO_RESULTS" })));
    const result = await c.action(api.travelActions.routeLeg, { fromLat: 0, fromLng: 0, toLat: 1, toLng: 1, mode: "car", vaultSession });
    expect(result).toMatchObject({ available: false, reason: expect.stringContaining("ZERO_RESULTS") });
  });
  it("tells the user to check the itinerary if a booking save response is lost", async () => {
    vi.stubEnv("VAULT_ACCESS_TOKEN", "fixture-vault-token");
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify({ kind: "hotel", name: "Fixture" }) } }] }));
    vi.stubGlobal("fetch", fetch);
    const save = vi.fn(async () => { throw Error(`fixture response lost ${secret}`); });
    const ctx = { runQuery: async (_ref: unknown, args: { keyName?: string }) => args.keyName ? { value: secret } : null, runMutation: save };
    const handler = ingestBookingEmail as unknown as { _handler: (context: typeof ctx, args: { tripId: string; text: string; vaultSession: string }) => Promise<unknown> };
    const result = await handler._handler(ctx, { tripId: "fixture-trip", text: "Fixture", vaultSession: "fixture-session" });
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/check.*itinerary.*retry/i) });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(fetch).toHaveBeenCalledTimes(1); expect(save).toHaveBeenCalledTimes(1);
  });
});
