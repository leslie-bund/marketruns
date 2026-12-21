import type { RunnerProposedTrip } from "../../api/logistics-wire";

export function partitionRunnerTrips(trips: readonly RunnerProposedTrip[] | null): {
  firstMile: RunnerProposedTrip[] | null;
  secondMile: RunnerProposedTrip[] | null;
  lastMile: RunnerProposedTrip[] | null;
} {
  if (trips === null) return { firstMile: null, secondMile: null, lastMile: null };
  return {
    firstMile: trips.filter((trip) => trip.offer.route.leg === "first-mile"),
    secondMile: trips.filter((trip) => trip.offer.route.leg === "second-mile"),
    lastMile: trips.filter((trip) => trip.offer.route.leg === "last-mile"),
  };
}
