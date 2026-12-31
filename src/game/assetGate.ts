// Critical-asset loading gate (Dec 28 second + third playtests).
//
// Start and the watch timer stay gated until EVERY critical asset (the
// party GLBs and the first-fight enemy model) has loaded, or the player
// explicitly
// chooses to play with stand-ins after a failure. One failed asset used to
// ungate Start early (the error boundary marked the whole party "ready"
// while the rest were still streaming), and Retry left Start live while the
// loaders re-ran. This module is the pure state machine behind the gate so
// the failure/retry/degraded paths are unit-testable without a browser.

// "imp" is the first fight's enemy model: it used to sit outside the gate,
// so a failed enemy download silently swapped the imps for capsule
// stand-ins mid-fight. Later regions' foes stay non-critical (their failure
// is announced with a stand-ins banner instead of holding Start).
// The meshopt decoder is NOT a critical asset any more: it is bundled
// with the app (meshopt.ts), so there is no decoder download to gate
// on, and a decoder init failure routes to uncompressed models instead
// of holding Start.
export const CRITICAL_ASSETS = ["warden", "pusher", "trippy", "gun", "sword", "imp"] as const;
export type CriticalAssetId = (typeof CRITICAL_ASSETS)[number];

export type AssetStatus = "pending" | "loaded" | "failed";

export type AssetGate = {
  /** bumped on every Retry; reports from an older generation are ignored */
  generation: number;
  status: Record<CriticalAssetId, AssetStatus>;
  /** player explicitly chose stand-ins after a critical failure */
  degraded: boolean;
};

export function freshAssetGate(generation = 0): AssetGate {
  const status = {} as Record<CriticalAssetId, AssetStatus>;
  for (const id of CRITICAL_ASSETS) status[id] = "pending";
  return { generation, status, degraded: false };
}

/** Gate open: all critical assets loaded, or degraded was explicitly chosen. */
export function assetGateOpen(gate: AssetGate): boolean {
  return gate.degraded || CRITICAL_ASSETS.every((id) => gate.status[id] === "loaded");
}

/** Critical assets that failed in the current generation. */
export function failedCritical(gate: AssetGate): CriticalAssetId[] {
  return CRITICAL_ASSETS.filter((id) => gate.status[id] === "failed");
}

/** True once every critical asset has settled (loaded or failed). */
export function assetGateSettled(gate: AssetGate): boolean {
  return CRITICAL_ASSETS.every((id) => gate.status[id] !== "pending");
}

function report(
  gate: AssetGate,
  id: CriticalAssetId,
  generation: number,
  status: AssetStatus,
): AssetGate {
  if (generation !== gate.generation) return gate; // stale loader from before a Retry
  if (gate.status[id] === status) return gate;
  // A loaded asset never un-loads within a generation; a failure report for
  // an already-loaded asset is a duplicate boundary, not new information.
  if (gate.status[id] === "loaded") return gate;
  return { ...gate, status: { ...gate.status, [id]: status } };
}

export function reportAssetLoaded(
  gate: AssetGate,
  id: CriticalAssetId,
  generation: number,
): AssetGate {
  return report(gate, id, generation, "loaded");
}

export function reportAssetFailed(
  gate: AssetGate,
  id: CriticalAssetId,
  generation: number,
): AssetGate {
  return report(gate, id, generation, "failed");
}

/**
 * Explicit degraded choice. Only meaningful after a critical failure:
 * choosing it while everything is still loading (or already loaded) does
 * not open the gate early.
 */
export function chooseDegraded(gate: AssetGate): AssetGate {
  if (gate.degraded || failedCritical(gate).length === 0) return gate;
  return { ...gate, degraded: true };
}

/** Retry: a fresh generation with everything pending and the gate closed. */
export function retryAssetGate(gate: AssetGate): AssetGate {
  return freshAssetGate(gate.generation + 1);
}
