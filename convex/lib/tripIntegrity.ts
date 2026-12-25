import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/** Read the parent in the same transaction as each child creation. */
export async function requireTrip(ctx: MutationCtx, tripId: Id<"trips">) {
  const trip = await ctx.db.get(tripId);
  if (!trip) throw new Error("Trip not found.");
  return trip;
}

/** The itinerary item must belong to both the requested trip and its day. */
export async function requireTripDay(ctx: MutationCtx, tripId: Id<"trips">, dayId: Id<"tripDays">) {
  await requireTrip(ctx, tripId);
  const day = await ctx.db.get(dayId);
  if (!day || day.tripId !== tripId) throw new Error("Trip day not found.");
  return day;
}
