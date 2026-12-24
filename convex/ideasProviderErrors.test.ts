import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.*s");
afterEach(() => vi.unstubAllGlobals());

it("keeps the previous idea and does not expose a provider exception", async () => {
  const c = convexTest(schema, modules);
  const secret = "fixture-provider-secret-idea";
  await c.run(async (ctx) => {
    await ctx.db.insert("secrets", { service: "openrouter", keyName: "OPENROUTER_API_KEY", value: secret, scopes: [], aliases: [], sourceFiles: [] });
    await ctx.db.insert("dailyIdeas", { day: "2030-01-01", ideaText: "Existing idea", channelLogline: "Existing channel", generatedAt: 1 });
  });
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error(`synthetic failure ${secret}`); }));
  const result = await c.action(internal.ideas.generateDaily, {});
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(result.error).toContain("kept previous doc");
  expect(await c.run(async (ctx) => await ctx.db.query("dailyIdeas").collect())).toMatchObject([{ ideaText: "Existing idea", channelLogline: "Existing channel" }]);
});
