/** Explicit browser capabilities. The server independently checks owner auth and
 * Convex continues to validate each function's arguments and permissions. */
export const HUB_QUERIES = [
  "alerts:list", "events:list", "expenses:list", "hunts:getRunRequest", "hunts:list", "ideas:latest", "notes:list",
  "projects:list", "settings:all", "travelCache:getCachedStays", "tripExtras:getTodosState", "tripExtras:listFlights",
  "tripExtras:listLegs", "tripExtras:listStays", "tripExtras:listTodos", "trips:getActiveSelection", "trips:getBudget", "trips:getFull", "trips:getPlaceEnrichmentState", "trips:getPlannerRestoreReview", "trips:getPlannerReview", "trips:list", "trips:listNewPlannerDrafts", "trips:listPlannerDrafts",
  "wealth:getAiIncome", "wealth:getHistory", "wealth:getLivePrices", "wealth:getRentalRevenue",
  "wealth:getSavingsCheckin", "wealth:getWealth", "widgets:list",
] as const;

export const HUB_MUTATIONS = [
  "alerts:add", "alerts:remove", "alerts:update", "events:create", "events:remove", "events:update",
  "expenses:add", "expenses:remove", "expenses:update", "hunts:add", "hunts:clearBlocked", "hunts:remove", "hunts:update",
  "notes:add", "notes:remove", "notes:reorder", "notes:update", "settings:set", "tripExtras:applyLegRoute", "tripExtras:cancelLegAdd", "tripExtras:addFlight",
  "tripExtras:addLeg", "tripExtras:addTodo", "tripExtras:removeFlight", "tripExtras:removeLeg",
  "tripExtras:removeStay", "tripExtras:removeTodo", "tripExtras:reorderLegs", "tripExtras:reorderTodos",
  "tripExtras:saveStay", "tripExtras:setStayLocked", "tripExtras:toggleTodo", "tripExtras:updateLeg",
  "trips:addItem", "trips:applyReviewedPlannerDraft", "trips:clearPreparedPlaceEnrichment", "trips:create", "trips:recoverNewPlannerDraft", "trips:removeItem", "trips:reorderItems", "trips:restoreReviewedPlannerSnapshot", "trips:saveToCalendar",
  "trips:setActive", "trips:setItemStatus", "trips:update", "wealth:checkinSavings", "wealth:removeAsset",
  "wealth:setCashValue", "wealth:setManualAssetValue", "wealth:upsertAsset", "widgets:reconcile",
  "widgets:reorder", "widgets:setEnabled", "widgets:setSize", "widgets:upsert",
] as const;

export const HUB_ACTIONS = [
  "hunts:runNow", "renderActions:providerDealsLive", "travelActions:enrichTripPlaces", "travelActions:flightStatus",
  "travelActions:groundFares", "travelActions:ingestBookingEmail", "travelActions:planTrip", "travelActions:ppHotels",
  "travelActions:resolveStayByName", "travelActions:resolveStayLink", "travelActions:resolveStayOffers",
  "travelActions:routeLeg", "travelActions:searchFlights", "travelActions:searchStays", "wealthActions:refreshAll",
] as const;

export function allowedHubFunction(kind: "query" | "mutation" | "action", name: string): boolean {
  const allowed: readonly string[] = kind === "query" ? HUB_QUERIES : kind === "mutation" ? HUB_MUTATIONS : HUB_ACTIONS;
  return allowed.includes(name);
}
