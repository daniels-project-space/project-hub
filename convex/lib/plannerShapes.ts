import { v } from "convex/values";

export const newTripValidator = v.object({
  title: v.string(),
  startDate: v.optional(v.string()),
  endDate: v.optional(v.string()),
  budgetGbp: v.optional(v.number()),
  currency: v.optional(v.string()),
  originCity: v.optional(v.string()),
  destCity: v.optional(v.string()),
  destLat: v.optional(v.number()),
  destLng: v.optional(v.number()),
  destCountryCode: v.optional(v.string()),
  active: v.optional(v.boolean()),
});
