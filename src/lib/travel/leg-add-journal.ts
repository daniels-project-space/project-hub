import type { Id } from "../../../convex/_generated/dataModel";

export type LegAddRequest = { tripId: Id<"trips">; operationId: string; city: string; lat?: number; lng?: number; countryCode?: string; arriveDate?: string; departDate?: string };
const prefix = "project-hub:trip-leg-add:v1:";
function key(tripId: Id<"trips">, slot: string) { return `${prefix}${slot}:${tripId}`; }
function validate(value: unknown, tripId: Id<"trips">): LegAddRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid saved stop request.");
  const request = value as Record<string, unknown>, allowed = new Set(["tripId", "operationId", "city", "lat", "lng", "countryCode", "arriveDate", "departDate"]);
  if (Object.keys(request).some(name => !allowed.has(name)) || request.tripId !== tripId || typeof request.operationId !== "string" ||
      !/^[A-Za-z0-9_-]{16,128}$/.test(request.operationId) || typeof request.city !== "string" || !request.city.trim() ||
      [request.lat, request.lng].some(value => value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) ||
      [request.countryCode, request.arriveDate, request.departDate].some(value => value !== undefined && typeof value !== "string")) {
    throw new Error("Invalid saved stop request.");
  }
  return value as LegAddRequest;
}
export function readLegAdd(storage: Storage, tripId: Id<"trips">, slot: string): LegAddRequest | null {
  const raw = storage.getItem(key(tripId, slot));
  return raw === null ? null : validate(JSON.parse(raw), tripId);
}
export function writeLegAdd(storage: Storage, tripId: Id<"trips">, slot: string, request: LegAddRequest): void {
  validate(request, tripId);
  const raw = JSON.stringify(request), storageKey = key(tripId, slot);
  storage.setItem(storageKey, raw);
  if (storage.getItem(storageKey) !== raw) throw new Error("Stop recovery could not be saved.");
}
export function clearLegAdd(storage: Storage, tripId: Id<"trips">, slot: string, request: LegAddRequest): void {
  const current = readLegAdd(storage, tripId, slot);
  const identity = (value: LegAddRequest) => JSON.stringify([value.tripId, value.operationId, value.city, value.lat ?? null, value.lng ?? null, value.countryCode ?? null, value.arriveDate ?? null, value.departDate ?? null]);
  if (!current || identity(current) !== identity(request)) throw new Error("Saved stop request changed.");
  const storageKey = key(tripId, slot); storage.removeItem(storageKey);
  if (storage.getItem(storageKey) !== null) throw new Error("Stop recovery could not be cleared.");
}
