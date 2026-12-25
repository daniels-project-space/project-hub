// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";

const state = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) => getFunctionName(ref) === "travelCache:getCachedStays" ? undefined : [],
  useMutation: () => vi.fn(), useAction: () => vi.fn(),
}));
vi.mock("@/lib/hub-react", () => ({ useHubMutation: () => state.update }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/travel/use-trip-budget", () => ({ useTripBudget: () => ({ budget: 0 }) }));
vi.mock("@/components/travel/budget-control", () => ({ BudgetStatus: () => null }));
vi.mock("@/components/travel/trip-journey", () => ({ TripJourney: () => null }));
import { TripsOverview } from "./trips-overview";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("sends overview metadata controls with the observed revision and reports conflicts", async () => {
  const trip = { _id: "trip-fixture" as never, title: "Synthetic trip", travelers: 2, metadataRevision: 4 };
  state.update.mockResolvedValue(undefined);
  const node = document.createElement("div"); document.body.append(node);
  const root = createRoot(node);
  try {
    await act(async () => root.render(<TripsOverview tripId={trip._id} trip={trip} trips={[trip]} onSelectTrip={() => {}} />));
    const click = async (label: string) => {
      const button = [...node.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
      if (!button) throw Error(`Missing ${label}`);
      await act(async () => { button.click(); await Promise.resolve(); });
    };
    await click("+");
    expect(state.update).toHaveBeenLastCalledWith({ tripId: trip._id, patch: { travelers: 3 }, expectedMetadataRevision: 4 });
    await click("villas");
    expect(state.update).toHaveBeenLastCalledWith({ tripId: trip._id, patch: { stayStyle: "villas" }, expectedMetadataRevision: 4 });
    state.update.mockRejectedValueOnce(new Error("conflict"));
    await click("−");
    expect(state.update).toHaveBeenLastCalledWith({ tripId: trip._id, patch: { travelers: 1 }, expectedMetadataRevision: 4 });
    expect(node.textContent).toContain("Trip changes could not be confirmed");
  } finally {
    await act(async () => root.unmount()); node.remove(); state.update.mockReset();
  }
});
