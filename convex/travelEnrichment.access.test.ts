import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("place enrichment concurrency", () => {
  for (const firstEntry of ["public", "internal"] as const) {
    it(`does not overlap provider lookups from ${firstEntry} and the sibling entry path`, async () => {
      vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
      vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
      vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
      const c = convexTest(schema, modules), vaultSession = createVaultSession();
      const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
      const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
      await c.mutation(api.trips.addItem, { tripId, dayId, title: "Fixture place", kind: "place", vaultSession });
      await c.run(async ctx => ctx.db.insert("secrets", { service: "google", keyName: "GOOGLE_PLACES_API_KEY", value: "synthetic-key", scopes: [], aliases: [], sourceFiles: [] }));
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const fetchMock = vi.fn(async () => { await gate; return Response.json({ status: "ZERO_RESULTS", candidates: [] }); });
      vi.stubGlobal("fetch", fetchMock);
      const invoke = (entry: "public" | "internal") => entry === "public"
        ? c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession })
        : c.action(internal.travelActions.enrichTripPlacesInternal, { tripId });
      const first = invoke(firstEntry);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      const second = invoke(firstEntry === "public" ? "internal" : "public");
      try {
        const result = await Promise.race([second, new Promise<"timed-out">(resolve => setTimeout(() => resolve("timed-out"), 500))]);
        expect(result).toEqual({ enriched: 0, reason: "enrichment already in progress" });
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally { release(); await Promise.allSettled([first, second]); }
    });
  }
  it("reads the updated itinerary after a completed run before issuing another provider call", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
    await c.mutation(api.trips.addItem, { tripId, dayId, title: "Fixture place", kind: "place", vaultSession });
    await c.run(async ctx => ctx.db.insert("secrets", { service: "google", keyName: "GOOGLE_PLACES_API_KEY", value: "synthetic-key", scopes: [], aliases: [], sourceFiles: [] }));
    let step = 0;
    const fetchMock = vi.fn(async () => {
      step++;
      if (step === 1) return Response.json({ status: "OK", candidates: [{ place_id: "synthetic-place" }] });
      if (step === 2) return Response.json({ status: "OK", result: { website: "https://provider.example/place", photos: [{ photo_reference: "synthetic-photo" }] } });
      return new Response("synthetic image bytes", { headers: { "content-type": "image/png" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    expect((await c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession })).enriched).toBe(1);
    expect(await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId })).toEqual({ enriched: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("only recovers an observed pre-provider claim and fences its former worker", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    expect(await c.mutation(internal.trips._claimPlaceEnrichment, { tripId, token: "first" })).toEqual({ claimed: true });
    const state = await c.query(api.trips.getPlaceEnrichmentState, { tripId, vaultSession });
    expect(state).toMatchObject({ phase: "prepared" });
    await expect(c.query(api.trips.getPlaceEnrichmentState, { tripId })).rejects.toThrow();
    await expect(c.mutation(api.trips.clearPreparedPlaceEnrichment, { tripId, expectedRunId: state!.runId })).rejects.toThrow();
    expect(await c.mutation(api.trips.clearPreparedPlaceEnrichment, { tripId, expectedRunId: state!.runId, vaultSession })).toBe(true);
    expect(await c.mutation(internal.trips._startPlaceEnrichmentProvider, { tripId, token: "first" })).toBe(false);
    expect(await c.mutation(internal.trips._claimPlaceEnrichment, { tripId, token: "second" })).toEqual({ claimed: true });
    expect(await c.mutation(api.trips.clearPreparedPlaceEnrichment, { tripId, expectedRunId: state!.runId, vaultSession })).toBe(false);
    expect(await c.mutation(internal.trips._startPlaceEnrichmentProvider, { tripId, token: "second" })).toBe(true);
    const started = await c.query(api.trips.getPlaceEnrichmentState, { tripId, vaultSession });
    expect(started).toMatchObject({ phase: "provider_started" });
    expect(await c.mutation(api.trips.clearPreparedPlaceEnrichment, { tripId, expectedRunId: started!.runId, vaultSession })).toBe(false);
  });

  it("never treats a phase-less legacy claim as safe to clear", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    const runId = await c.run(async ctx => ctx.db.insert("placeEnrichmentRuns", { tripId, token: "legacy", startedAt: 1 }));
    expect((await c.query(api.trips.getPlaceEnrichmentState, { tripId, vaultSession }))?.phase).toBe("provider_started");
    expect(await c.mutation(api.trips.clearPreparedPlaceEnrichment, { tripId, expectedRunId: runId, vaultSession })).toBe(false);
  });

  for (const entry of ["public", "internal"] as const) {
    for (const failure of ["quota", "missing-status", "http", "bad-candidates", "inconsistent-zero", "details-denied", "bad-details", "bad-photo", "bad-image", "empty-image"] as const) {
      it(`holds ${failure} provider responses without saving a false result through the ${entry} path`, async () => {
        vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
        vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
        vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
        const c = convexTest(schema, modules), vaultSession = createVaultSession();
        const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
        const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
        await c.mutation(api.trips.addItem, { tripId, dayId, title: "Fixture place", kind: "place", vaultSession });
        await c.run(async ctx => ctx.db.insert("secrets", { service: "google", keyName: "GOOGLE_PLACES_API_KEY", value: "synthetic-key", scopes: [], aliases: [], sourceFiles: [] }));
        let step = 0;
        const fetchMock = vi.fn(async () => {
          step++;
          if (step === 1 && failure === "quota") return Response.json({ status: "OVER_QUERY_LIMIT", candidates: [] });
          if (step === 1 && failure === "missing-status") return Response.json({ candidates: [] });
          if (step === 1 && failure === "http") return new Response("error", { status: 503 });
          if (step === 1 && failure === "bad-candidates") return Response.json({ status: "OK", candidates: [{}] });
          if (step === 1 && failure === "inconsistent-zero") return Response.json({ status: "ZERO_RESULTS", candidates: [{ place_id: "synthetic-place" }] });
          if (step === 1) return Response.json({ status: "OK", candidates: [{ place_id: "synthetic-place" }] });
          if (step === 2 && failure === "details-denied") return Response.json({ status: "REQUEST_DENIED" });
          if (step === 2 && failure === "bad-details") return Response.json({ status: "OK", result: [] });
          if (step === 2) return Response.json({ status: "OK", result: { website: "https://provider.example/place", photos: [{ photo_reference: "synthetic-photo" }] } });
          if (failure === "bad-image") return new Response("invalid", { headers: { "content-type": "text/plain" } });
          if (failure === "empty-image") return new Response("", { headers: { "content-type": "image/png" } });
          return new Response("invalid", { status: 403, headers: { "content-type": "text/plain" } });
        });
        vi.stubGlobal("fetch", fetchMock);
        const run = entry === "public" ? c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession }) : c.action(internal.travelActions.enrichTripPlacesInternal, { tripId });
        expect(await run).toEqual({ enriched: 0, reason: "enrichment outcome needs review" });
        const item = (await c.query(api.trips.getFull, { tripId, vaultSession }))?.items[0];
        expect(item?.link).toBeUndefined(); expect(item?.image).toBeUndefined();
        expect((await c.query(api.trips.getPlaceEnrichmentState, { tripId, vaultSession }))?.phase).toBe("provider_started");
        const calls = fetchMock.mock.calls.length;
        expect((await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId })).reason).toBe("enrichment already in progress");
        expect(fetchMock).toHaveBeenCalledTimes(calls);
      });
    }
  }

  for (const entry of ["public", "internal"] as const) {
    it(`preserves the Maps fallback for a genuine no-result search through the ${entry} path`, async () => {
      vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
      vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40)); vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
      const c = convexTest(schema, modules), vaultSession = createVaultSession();
      const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
      const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
      await c.mutation(api.trips.addItem, { tripId, dayId, title: "Fixture place", kind: "place", vaultSession });
      await c.run(async ctx => ctx.db.insert("secrets", { service: "google", keyName: "GOOGLE_PLACES_API_KEY", value: "synthetic-key", scopes: [], aliases: [], sourceFiles: [] }));
      const fetchMock = vi.fn(async () => Response.json({ status: "ZERO_RESULTS", candidates: [] })); vi.stubGlobal("fetch", fetchMock);
      const result = entry === "public" ? await c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession }) : await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId });
      expect(result).toEqual({ enriched: 1 }); expect(fetchMock).toHaveBeenCalledTimes(1);
      expect((await c.query(api.trips.getFull, { tripId, vaultSession }))?.items[0].link).toContain("google.com/maps/search");
      expect(await c.query(api.trips.getPlaceEnrichmentState, { tripId, vaultSession })).toBeNull();
    });
  }

  for (const status of ["ZERO_RESULTS", "NOT_FOUND"] as const) {
    it(`keeps a genuine ${status} detail lookup as a useful Maps fallback`, async () => {
      vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
      vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40)); vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
      const c = convexTest(schema, modules), vaultSession = createVaultSession();
      const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
      const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
      await c.mutation(api.trips.addItem, { tripId, dayId, title: "Fixture place", kind: "place", vaultSession });
      await c.run(async ctx => ctx.db.insert("secrets", { service: "google", keyName: "GOOGLE_PLACES_API_KEY", value: "synthetic-key", scopes: [], aliases: [], sourceFiles: [] }));
      let step = 0;
      vi.stubGlobal("fetch", vi.fn(async () => ++step === 1
        ? Response.json({ status: "OK", candidates: [{ place_id: "synthetic-place" }] })
        : Response.json({ status })));
      expect(await c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession })).toEqual({ enriched: 1 });
      expect((await c.query(api.trips.getFull, { tripId, vaultSession }))?.items[0].link).toContain("google.com/maps/search");
      expect(await c.query(api.trips.getPlaceEnrichmentState, { tripId, vaultSession })).toBeNull();
    });
  }

  it("holds an uncertain provider failure and does not issue another lookup", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
    await c.mutation(api.trips.addItem, { tripId, dayId, title: "Fixture place", kind: "place", vaultSession });
    await c.run(async ctx => ctx.db.insert("secrets", { service: "google", keyName: "GOOGLE_PLACES_API_KEY", value: "synthetic-key", scopes: [], aliases: [], sourceFiles: [] }));
    const fetchMock = vi.fn(async () => { throw new Error("Synthetic lost provider response"); });
    vi.stubGlobal("fetch", fetchMock);
    expect(await c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession })).toEqual({ enriched: 0, reason: "enrichment outcome needs review" });
    expect(await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId })).toEqual({ enriched: 0, reason: "enrichment already in progress" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await c.mutation(internal.trips._releasePlaceEnrichment, { tripId, token: "wrong-token" })).toBe(false);
    expect(await c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession })).toEqual({ enriched: 0, reason: "enrichment already in progress" });
  });

  it("releases a no-key run so a later configured attempt can proceed", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
    vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    expect(await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId })).toEqual({ enriched: 0, reason: "GOOGLE_PLACES_API_KEY absent" });
    expect(await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId })).toEqual({ enriched: 0, reason: "GOOGLE_PLACES_API_KEY absent" });
  });

  it("keeps an accepted upload when its mutation is replayed after an edit", async () => {
    vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
    const c = convexTest(schema, modules), vaultSession = createVaultSession();
    const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
    const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
    const itemId = await c.mutation(api.trips.addItem, { tripId, dayId, title: "Fixture place", kind: "place", vaultSession });
    const uploadedImageId = await c.run(async ctx => ctx.storage.store(new Blob(["synthetic image"])));
    const image = await c.run(async ctx => ctx.storage.getUrl(uploadedImageId));
    const args = { tripId, itemId, uploadedImageId, expected: { title: "Fixture place", kind: "place", destCity: "" }, patch: { image: image! } };
    expect(await c.mutation(internal.trips._applyPlaceEnrichment, args)).toEqual({ applied: true });
    await c.mutation(api.trips.updateItem, { itemId, patch: { title: "Changed place" }, vaultSession });
    expect(await c.mutation(internal.trips._applyPlaceEnrichment, args)).toEqual({ applied: true });
    await expect(c.mutation(internal.trips._applyPlaceEnrichment, { ...args, patch: { image: "https://different.example/image" } })).rejects.toThrow("different enrichment request");
    expect(await c.run(async ctx => ctx.storage.getUrl(uploadedImageId))).toBe(image);
  });
  for (const entry of ["public", "internal"] as const) {
    for (const edit of ["link", "title", "destination", "address", "kind", "remove"] as const) {
      it(`preserves a concurrent ${edit} edit through the ${entry} entry path`, async () => {
        vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
        vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
        vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
        const c = convexTest(schema, modules), vaultSession = createVaultSession();
        const tripId = await c.mutation(api.trips.create, { title: "Fixture", destCity: "Original city", vaultSession });
        const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
        const itemId = await c.mutation(api.trips.addItem, { tripId, dayId, title: "Original place", kind: "place", vaultSession });
        await c.run(async ctx => ctx.db.insert("secrets", { service: "google", keyName: "GOOGLE_PLACES_API_KEY", value: "synthetic-key", scopes: [], aliases: [], sourceFiles: [] }));
        vi.stubGlobal("fetch", vi.fn(async () => {
          if (edit === "link") await c.mutation(api.trips.updateItem, { itemId, patch: { link: "https://owner.example/place" }, vaultSession });
          else if (edit === "title") await c.mutation(api.trips.updateItem, { itemId, patch: { title: "Updated place" }, vaultSession });
          else if (edit === "destination") await c.mutation(api.trips.update, { tripId, patch: { destCity: "Updated city" }, expectedMetadataRevision: 0, vaultSession });
          else if (edit === "address") await c.mutation(api.trips.updateItem, { itemId, patch: { address: "Updated address" }, vaultSession });
          else if (edit === "kind") await c.mutation(api.trips.updateItem, { itemId, patch: { kind: "transport" }, vaultSession });
          else await c.mutation(api.trips.removeItem, { itemId, vaultSession });
          return Response.json({ status: "ZERO_RESULTS", candidates: [] });
        }));
        const result = entry === "public"
          ? await c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession })
          : await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId });
        const item = (await c.query(api.trips.getFull, { tripId, vaultSession }))?.items[0];
        expect(item?.link).toBe(edit === "link" ? "https://owner.example/place" : undefined);
        expect(result.enriched).toBe(0);
      });
    }

    it(`fills a missing image without replacing a concurrently added link through the ${entry} path`, async () => {
      vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
      vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
      vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
      const c = convexTest(schema, modules), vaultSession = createVaultSession();
      const tripId = await c.mutation(api.trips.create, { title: "Fixture", destCity: "Fixture city", vaultSession });
      const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
      const itemId = await c.mutation(api.trips.addItem, { tripId, dayId, title: "Fixture place", kind: "place", vaultSession });
      await c.run(async ctx => ctx.db.insert("secrets", { service: "google", keyName: "GOOGLE_PLACES_API_KEY", value: "synthetic-key", scopes: [], aliases: [], sourceFiles: [] }));
      let step = 0;
      vi.stubGlobal("fetch", vi.fn(async () => {
        step += 1;
        if (step === 1) {
          await c.mutation(api.trips.updateItem, { itemId, patch: { link: "https://owner.example/place" }, vaultSession });
          return Response.json({ status: "OK", candidates: [{ place_id: "synthetic-place" }] });
        }
        if (step === 2) return Response.json({ status: "OK", result: { website: "https://provider.example/place", photos: [{ photo_reference: "synthetic-photo" }] } });
        return new Response("synthetic image bytes", { headers: { "content-type": "image/png" } });
      }));
      const result = entry === "public"
        ? await c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession })
        : await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId });
      const item = (await c.query(api.trips.getFull, { tripId, vaultSession }))?.items[0];
      expect(item?.link).toBe("https://owner.example/place");
      expect(item?.image).toBeTruthy();
      expect(await c.run(async ctx => (await ctx.db.system.query("_storage").collect()).length)).toBe(1);
      expect(result.enriched).toBe(1);
      expect(step).toBe(3);
    });

    it(`deletes an unreferenced upload after the item changes through the ${entry} path`, async () => {
      vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
      vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
      vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
      const c = convexTest(schema, modules), vaultSession = createVaultSession();
      const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
      const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
      const itemId = await c.mutation(api.trips.addItem, { tripId, dayId, title: "Fixture place", kind: "place", vaultSession });
      await c.run(async ctx => ctx.db.insert("secrets", { service: "google", keyName: "GOOGLE_PLACES_API_KEY", value: "synthetic-key", scopes: [], aliases: [], sourceFiles: [] }));
      let step = 0;
      vi.stubGlobal("fetch", vi.fn(async () => {
        step += 1;
        if (step === 1) return Response.json({ status: "OK", candidates: [{ place_id: "synthetic-place" }] });
        if (step === 2) return Response.json({ status: "OK", result: { photos: [{ photo_reference: "synthetic-photo" }] } });
        await c.mutation(api.trips.updateItem, { itemId, patch: { title: "Changed place" }, vaultSession });
        return new Response("synthetic image bytes", { headers: { "content-type": "image/png" } });
      }));
      const result = entry === "public"
        ? await c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession })
        : await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId });
      const item = (await c.query(api.trips.getFull, { tripId, vaultSession }))?.items[0];
      expect(item?.title).toBe("Changed place");
      expect(item?.image).toBeUndefined();
      expect(result.enriched).toBe(0);
      expect(await c.run(async ctx => (await ctx.db.system.query("_storage").collect()).length)).toBe(0);
    });

    it(`preserves a concurrently added image through the ${entry} path`, async () => {
      vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
      vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
      vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
      const c = convexTest(schema, modules), vaultSession = createVaultSession();
      const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
      const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
      const itemId = await c.mutation(api.trips.addItem, { tripId, dayId, title: "Fixture place", kind: "place", vaultSession });
      await c.run(async ctx => ctx.db.insert("secrets", { service: "google", keyName: "GOOGLE_PLACES_API_KEY", value: "synthetic-key", scopes: [], aliases: [], sourceFiles: [] }));
      let step = 0;
      vi.stubGlobal("fetch", vi.fn(async () => {
        step += 1;
        if (step === 1) {
          await c.mutation(api.trips.updateItem, { itemId, patch: { image: "https://owner.example/image" }, vaultSession });
          return Response.json({ status: "OK", candidates: [{ place_id: "synthetic-place" }] });
        }
        if (step === 2) return Response.json({ status: "OK", result: { website: "https://provider.example/place", photos: [{ photo_reference: "synthetic-photo" }] } });
        return new Response("synthetic image bytes", { headers: { "content-type": "image/png" } });
      }));
      const result = entry === "public"
        ? await c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession })
        : await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId });
      const item = (await c.query(api.trips.getFull, { tripId, vaultSession }))?.items[0];
      expect(item?.image).toBe("https://owner.example/image");
      expect(await c.run(async ctx => (await ctx.db.system.query("_storage").collect()).length)).toBe(0);
      expect(item?.link).toBe("https://provider.example/place");
      expect(result.enriched).toBe(1);
    });
  }
});
