import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { createVaultSession } from "../src/lib/vault-control";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("place enrichment concurrency", () => {
  for (const size of [8 * 1024 * 1024, 8 * 1024 * 1024 + 1]) {
    it(`preserves every byte of a ${size}-byte photo`, async () => {
      vi.stubEnv("PROJECT_HUB_VAULT_SESSION_SECRET", "s".repeat(48));
      vi.stubEnv("VAULT_ROOT_TOKEN", "q".repeat(40));
      vi.stubEnv("VAULT_ACCESS_TOKEN", "q".repeat(40));
      const c = convexTest(schema, modules), vaultSession = createVaultSession();
      const tripId = await c.mutation(api.trips.create, { title: "Fixture", vaultSession });
      const dayId = await c.mutation(api.trips.addDay, { tripId, dayIndex: 0, vaultSession });
      await c.mutation(api.trips.addItem, { tripId, dayId, title: "Fixture place", kind: "place", vaultSession });
      await c.run(async ctx => ctx.db.insert("secrets", { service: "google", keyName: "GOOGLE_PLACES_API_KEY", value: "synthetic-key", scopes: [], aliases: [], sourceFiles: [] }));
      const bytes = new Uint8Array(size).fill(0x5a);
      let step = 0;
      vi.stubGlobal("fetch", vi.fn(async () => {
        step += 1;
        if (step === 1) return Response.json({ candidates: [{ place_id: "synthetic-place" }] });
        if (step === 2) return Response.json({ result: { photos: [{ photo_reference: "synthetic-photo" }] } });
        return new Response(bytes, { headers: { "content-type": "image/png" } });
      }));
      expect((await c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession })).enriched).toBe(1);
      const files = await c.run(async ctx => ctx.db.system.query("_storage").collect());
      expect(files).toHaveLength(1);
      const saved = await c.run(async ctx => {
        const blob = await ctx.storage.get(files[0]._id);
        return { size: blob?.size, intact: blob ? new Uint8Array(await blob.arrayBuffer()).every(value => value === 0x5a) : false };
      });
      expect(saved.size).toBe(size);
      expect(saved.intact).toBe(true);
    }, 15000);
  }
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
          else if (edit === "destination") await c.mutation(api.trips.update, { tripId, patch: { destCity: "Updated city" }, vaultSession });
          else if (edit === "address") await c.mutation(api.trips.updateItem, { itemId, patch: { address: "Updated address" }, vaultSession });
          else if (edit === "kind") await c.mutation(api.trips.updateItem, { itemId, patch: { kind: "transport" }, vaultSession });
          else await c.mutation(api.trips.removeItem, { itemId, vaultSession });
          return Response.json({ candidates: [] });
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
          return Response.json({ candidates: [{ place_id: "synthetic-place" }] });
        }
        if (step === 2) return Response.json({ result: { website: "https://provider.example/place", photos: [{ photo_reference: "synthetic-photo" }] } });
        return new Response("synthetic image bytes", { headers: { "content-type": "image/png" } });
      }));
      const result = entry === "public"
        ? await c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession })
        : await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId });
      const item = (await c.query(api.trips.getFull, { tripId, vaultSession }))?.items[0];
      expect(item?.link).toBe("https://owner.example/place");
      expect(item?.image).toBeTruthy();
      const files = await c.run(async ctx => ctx.db.system.query("_storage").collect());
      expect(files).toHaveLength(1);
      const saved = await c.run(async ctx => {
        const blob = await ctx.storage.get(files[0]._id);
        return { text: await blob?.text(), type: blob?.type };
      });
      expect(saved.text).toBe("synthetic image bytes");
      expect(saved.type).toBe("image/png");
      expect(result.enriched).toBe(1);
      expect(step).toBe(3);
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
          return Response.json({ candidates: [{ place_id: "synthetic-place" }] });
        }
        if (step === 2) return Response.json({ result: { website: "https://provider.example/place", photos: [{ photo_reference: "synthetic-photo" }] } });
        return new Response("synthetic image bytes", { headers: { "content-type": "image/png" } });
      }));
      const result = entry === "public"
        ? await c.action(api.travelActions.enrichTripPlaces, { tripId, vaultSession })
        : await c.action(internal.travelActions.enrichTripPlacesInternal, { tripId });
      const item = (await c.query(api.trips.getFull, { tripId, vaultSession }))?.items[0];
      expect(item?.image).toBe("https://owner.example/image");
      expect(item?.link).toBe("https://provider.example/place");
      expect(result.enriched).toBe(1);
      expect(await c.run(async ctx => ctx.db.system.query("_storage").collect())).toHaveLength(0);
    });
  }
});
