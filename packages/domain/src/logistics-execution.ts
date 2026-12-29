export interface MarketPalletLimits {
  maxWeightKg: number;
  maxVolumeCm3: number;
  maxCartCount?: number | null;
  maxBagCount?: number | null;
}

export interface PalletLoad {
  cartCount: number;
  bagCount: number;
  weightKg: number;
  volumeCm3: number;
}

export type PalletReadiness =
  | { status: "ready"; reason: "limit-reached" | "next-cart-exceeds-limit" }
  | { status: "waiting"; reason: "awaiting-load" | "below-limits" }
  | { status: "triage"; reason: "cart-exceeds-empty-limit" };

function positive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${label} must be positive and finite`);
}

function nonnegative(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`${label} must be non-negative and finite`);
}

function validateLoad(load: PalletLoad): void {
  if (!Number.isSafeInteger(load.cartCount) || load.cartCount < 0) throw new RangeError("Pallet Cart count must be non-negative");
  if (!Number.isSafeInteger(load.bagCount) || load.bagCount < 0) throw new RangeError("Pallet Bag count must be non-negative");
  nonnegative(load.weightKg, "Pallet weight");
  nonnegative(load.volumeCm3, "Pallet volume");
  if ((load.cartCount === 0) !== (load.bagCount === 0 && load.weightKg === 0 && load.volumeCm3 === 0)) {
    throw new RangeError("Empty and nonempty Pallet measurements disagree");
  }
}

function exceeds(load: PalletLoad, limits: MarketPalletLimits): boolean {
  return load.weightKg > limits.maxWeightKg || load.volumeCm3 > limits.maxVolumeCm3 ||
    (limits.maxCartCount != null && load.cartCount > limits.maxCartCount) ||
    (limits.maxBagCount != null && load.bagCount > limits.maxBagCount);
}

export function palletReadiness(
  load: PalletLoad,
  limits: MarketPalletLimits,
  nextCart?: PalletLoad,
): PalletReadiness {
  validateLoad(load);
  positive(limits.maxWeightKg, "Pallet weight limit");
  positive(limits.maxVolumeCm3, "Pallet volume limit");
  if (nextCart) validateLoad(nextCart);
  if (nextCart && load.cartCount === 0 && exceeds(nextCart, limits)) return { status: "triage", reason: "cart-exceeds-empty-limit" };
  if (exceeds(load, limits)) throw new RangeError("Pallet exceeds its configured limits");
  if (load.cartCount === 0) return { status: "waiting", reason: "awaiting-load" };
  if (
    load.weightKg === limits.maxWeightKg || load.volumeCm3 === limits.maxVolumeCm3 ||
    load.cartCount === limits.maxCartCount || load.bagCount === limits.maxBagCount
  ) return { status: "ready", reason: "limit-reached" };
  if (nextCart && exceeds({
    cartCount: load.cartCount + nextCart.cartCount,
    bagCount: load.bagCount + nextCart.bagCount,
    weightKg: load.weightKg + nextCart.weightKg,
    volumeCm3: load.volumeCm3 + nextCart.volumeCm3,
  }, limits)) return { status: "ready", reason: "next-cart-exceeds-limit" };
  return { status: "waiting", reason: "below-limits" };
}

export interface ExecutionPallet {
  id: string;
  marketId: string;
  originPointId: string;
  destinationPointId: string;
  cartIds: string[];
  bagCount: number;
  weightKg: number;
  volumeCm3: number;
}

export interface RunnerVehicleCapacity {
  runnerId: string;
  marketIds: string[];
  weightCapacityKg: number;
  volumeCapacityCm3: number;
}

export interface ExecutionStopInput {
  pointId: string;
  kind: "sortation" | "consolidation";
  loadPalletIds?: string[];
  unloadPalletIds?: string[];
}

export interface ExecutionStop extends ExecutionStopInput {
  sequence: number;
  loadPalletIds: string[];
  unloadPalletIds: string[];
  throughPalletIds: string[];
  segmentWeightKg: number;
  segmentVolumeCm3: number;
}

export interface ExecutionPlan {
  id: string;
  version: number;
  originPointId: string;
  palletIds: string[];
  stops: ExecutionStop[];
  initialWeightKg: number;
  initialVolumeCm3: number;
  runnerId: string;
}

function validatePallet(pallet: ExecutionPallet): void {
  if (!pallet.id || !pallet.marketId || !pallet.originPointId || !pallet.destinationPointId) throw new Error("Pallet ids are required");
  if (new Set(pallet.cartIds).size !== pallet.cartIds.length || pallet.cartIds.length === 0) throw new RangeError("Pallet requires unique whole Carts");
  validateLoad({
    cartCount: pallet.cartIds.length,
    bagCount: pallet.bagCount,
    weightKg: pallet.weightKg,
    volumeCm3: pallet.volumeCm3,
  });
}

function total(pallets: ExecutionPallet[]): { weightKg: number; volumeCm3: number } {
  return pallets.reduce((sum, pallet) => ({
    weightKg: sum.weightKg + pallet.weightKg,
    volumeCm3: sum.volumeCm3 + pallet.volumeCm3,
  }), { weightKg: 0, volumeCm3: 0 });
}

function assertCapacity(pallets: ExecutionPallet[], vehicle: RunnerVehicleCapacity): void {
  const load = total(pallets);
  if (load.weightKg > vehicle.weightCapacityKg || load.volumeCm3 > vehicle.volumeCapacityCm3) {
    throw new RangeError("Runner vehicle weight or volume capacity exceeded");
  }
}

export function buildMultiStopExecutionPlan(input: {
  id: string;
  version: number;
  originPointId: string;
  pallets: ExecutionPallet[];
  stops: ExecutionStopInput[];
  vehicle: RunnerVehicleCapacity;
  singleMarketSortationPointIds?: string[];
}): ExecutionPlan {
  if (!Number.isSafeInteger(input.version) || input.version <= 0) throw new RangeError("Execution Plan version must be positive");
  if (input.pallets.length === 0 || input.stops.length === 0) throw new RangeError("Execution Plan requires Pallets and stops");
  const palletById = new Map(input.pallets.map((pallet) => [pallet.id, pallet]));
  if (palletById.size !== input.pallets.length) throw new RangeError("Execution Plan cannot contain duplicate Pallets");
  for (const pallet of input.pallets) validatePallet(pallet);
  const marketIds = new Set(input.pallets.map((pallet) => pallet.marketId));
  if ([...marketIds].some((marketId) => !input.vehicle.marketIds.includes(marketId))) throw new RangeError("Runner is not eligible for every Pallet Market");
  if (marketIds.size > 1 && input.stops.length > 3) throw new RangeError("Multi-Market Runner Trips allow at most three destination stops");
  const stopIds = input.stops.map((stop) => stop.pointId);
  if (new Set(stopIds).size !== stopIds.length) throw new RangeError("Execution Plan must be acyclic");
  if (marketIds.size === 1 && input.singleMarketSortationPointIds) {
    const allowedStops = new Set([...input.singleMarketSortationPointIds]);
    for (const stop of input.stops) {
      if (stop.kind === "sortation" && !allowedStops.has(stop.pointId)) throw new RangeError("Single-Market trip names an ineligible Sortation Point");
    }
    const sortationStops = input.stops.filter((stop) => stop.kind === "sortation").length;
    if (sortationStops > input.singleMarketSortationPointIds.length) throw new RangeError("Single-Market trip exceeds its Sortation Points");
    const final = input.stops.at(-1)!;
    if (final.kind !== "consolidation") throw new RangeError("Single-Market trip must finish at Consolidation");
  }

  const initialPallets = input.pallets.filter((pallet) => pallet.originPointId === input.originPointId);
  let onboard = new Set(initialPallets.map((pallet) => pallet.id));
  assertCapacity([...onboard].map((id) => palletById.get(id)!), input.vehicle);
  const availableAt = new Map<string, string>(input.pallets.filter((pallet) => pallet.originPointId !== input.originPointId).map((pallet) => [pallet.id, pallet.originPointId]));
  const stops: ExecutionStop[] = [];
  for (const [index, stop] of input.stops.entries()) {
    const loadIds = [...stop.loadPalletIds ?? []];
    const unloadIds = [...stop.unloadPalletIds ?? []];
    const actions = [...loadIds, ...unloadIds];
    if (new Set(actions).size !== actions.length || new Set(actions).size === 0 && stop.kind === "sortation") {
      throw new RangeError("Exchange stop actions must be nonempty and disjoint");
    }
    for (const id of loadIds) {
      if (availableAt.get(id) !== stop.pointId || onboard.has(id)) throw new RangeError(`Pallet ${id} cannot load at ${stop.pointId}`);
    }
    for (const id of unloadIds) {
      if (!onboard.has(id)) throw new RangeError(`Pallet ${id} cannot unload while offboard`);
    }
    for (const id of unloadIds) {
      onboard.delete(id);
      availableAt.set(id, stop.pointId);
    }
    const throughIds = [...onboard].sort();
    for (const id of loadIds) {
      onboard.add(id);
      availableAt.delete(id);
    }
    const segment = [...onboard].map((id) => palletById.get(id)!);
    assertCapacity(segment, input.vehicle);
    stops.push({
      pointId: stop.pointId,
      kind: stop.kind,
      sequence: index + 1,
      loadPalletIds: loadIds,
      unloadPalletIds: unloadIds,
      throughPalletIds: throughIds,
      segmentWeightKg: total(segment).weightKg,
      segmentVolumeCm3: total(segment).volumeCm3,
    });
  }
  if (onboard.size > 0) throw new RangeError("Every Pallet must unload before the trip completes");
  const stopKinds = new Map(input.stops.map((stop) => [stop.pointId, stop.kind]));
  for (const pallet of input.pallets) {
    const location = availableAt.get(pallet.id);
    if (!location || location !== pallet.destinationPointId && stopKinds.get(location) !== "sortation") {
      throw new RangeError(`Pallet ${pallet.id} is neither at its destination nor an authorized exchange Sortation Point`);
    }
  }
  const initial = total(initialPallets);
  return {
    id: input.id,
    version: input.version,
    originPointId: input.originPointId,
    palletIds: input.pallets.map((pallet) => pallet.id),
    stops,
    initialWeightKg: initial.weightKg,
    initialVolumeCm3: initial.volumeCm3,
    runnerId: input.vehicle.runnerId,
  };
}

export function planReadyPalletTrip(input: {
  id: string;
  version: number;
  originPointId: string;
  pallets: Array<ExecutionPallet & { ready: boolean; detourMs: number }>;
  anchorPalletId: string;
  vehicles: RunnerVehicleCapacity[];
}): ExecutionPlan {
  const anchor = input.pallets.find((pallet) => pallet.id === input.anchorPalletId);
  if (!anchor?.ready) throw new RangeError("An eligible ready anchor Pallet is required");
  if (anchor.originPointId !== input.originPointId) throw new RangeError("Anchor Pallet must start at the trip origin");
  const candidates = input.pallets.filter((pallet) => pallet.ready && pallet.originPointId === input.originPointId)
    .sort((left, right) => left.detourMs - right.detourMs || left.id.localeCompare(right.id));
  const vehicles = [...input.vehicles].sort((left, right) =>
    left.weightCapacityKg - right.weightCapacityKg || left.volumeCapacityCm3 - right.volumeCapacityCm3 || left.runnerId.localeCompare(right.runnerId)
  );
  for (const vehicle of vehicles) {
    const selected: ExecutionPallet[] = [];
    for (const pallet of candidates) {
      const next = [...selected, pallet];
      if (total(next).weightKg > vehicle.weightCapacityKg || total(next).volumeCm3 > vehicle.volumeCapacityCm3) continue;
      selected.push(pallet);
    }
    if (!selected.some((pallet) => pallet.id === anchor.id)) continue;
    const orderedDestinations = [...new Set(selected.map((pallet) => pallet.destinationPointId))];
    const multiMarket = new Set(selected.map((pallet) => pallet.marketId)).size > 1;
    if (multiMarket && orderedDestinations.length > 3) {
      const anchorDestinations = [anchor.destinationPointId, ...orderedDestinations.filter((id) => id !== anchor.destinationPointId)];
      const allowed = new Set(anchorDestinations.slice(0, 3));
      for (let index = selected.length - 1; index >= 0; index -= 1) {
        if (!allowed.has(selected[index]!.destinationPointId)) selected.splice(index, 1);
      }
    }
    const stops = [...new Set(selected.map((pallet) => pallet.destinationPointId))].map((pointId) => ({
      pointId,
      kind: "consolidation" as const,
      unloadPalletIds: selected.filter((pallet) => pallet.destinationPointId === pointId).map((pallet) => pallet.id),
    }));
    try {
      return buildMultiStopExecutionPlan({
        id: input.id,
        version: input.version,
        originPointId: input.originPointId,
        pallets: selected,
        stops,
        vehicle,
      });
    } catch {
      continue;
    }
  }
  throw new RangeError("No recorded Runner vehicle can carry the ready Pallet combination");
}
