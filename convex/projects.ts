import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import { requireProjectHubVaultSession, requireVaultWrite } from "./vaultAuth";

function validateProjectLinks(vercelUrl?: string, accessInfoUrl?: string) {
  if (vercelUrl !== undefined) {
    let deploymentUrl: URL;
    try {
      deploymentUrl = new URL(vercelUrl);
    } catch {
      throw new Error("Vercel URL must be an absolute HTTPS deployment URL, not a local listener.");
    }
    const hostname = deploymentUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const loopback = hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "::1" || hostname === "0.0.0.0" || /^127(?:\.\d{1,3}){3}$/.test(hostname);
    if (deploymentUrl.protocol !== "https:" || deploymentUrl.username || deploymentUrl.password || loopback) {
      throw new Error("Vercel URL must be an absolute HTTPS deployment URL, not a local listener.");
    }
  }

  if (accessInfoUrl !== undefined) {
    try {
      const hubOrigin = "https://project-hub.invalid";
      const infoUrl = new URL(accessInfoUrl, hubOrigin);
      if (!accessInfoUrl.startsWith("/") || accessInfoUrl.startsWith("//") || accessInfoUrl.includes("\\") || /[?#]/.test(accessInfoUrl) || infoUrl.origin !== hubOrigin) {
        throw new Error();
      }
    } catch {
      throw new Error("Access information URL must be a same-origin Hub path.");
    }
  }
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("projects").collect();
  },
});

export const getBySlug = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    return await ctx.db
      .query("projects")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
  },
});

export const upsert = mutation({
  args: {
    slug: v.string(),
    name: v.string(),
    description: v.optional(v.string()),
    vercelUrl: v.optional(v.string()),
    accessInfoUrl: v.optional(v.string()),
    githubUrl: v.optional(v.string()),
    status: v.string(),
    vaultToken: v.optional(v.string()),
    vaultSession: v.optional(v.string()),
  },
  handler: async (ctx, { vaultToken, vaultSession, ...args }) => {
    if (vaultToken !== undefined && vaultSession !== undefined) {
      throw new Error("Provide exactly one project credential");
    }
    if (vaultSession !== undefined) {
      await requireProjectHubVaultSession(vaultSession);
    } else {
      await requireVaultWrite(ctx, { vaultToken }, ["project-hub"]);
    }
    validateProjectLinks(args.vercelUrl, args.accessInfoUrl);
    const existing = await ctx.db
      .query("projects")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, args);
      return existing._id;
    }
    return await ctx.db.insert("projects", args);
  },
});
