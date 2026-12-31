// Bundled meshopt decoder (Gabriel's better route, Dec 30).
//
// The decoder used to be a script fetched from the R2 asset origin at
// runtime; a stalled fetch held Start behind watchdog/stall banners
// (rounds 12-15). It is now vendored in the app bundle
// (vendor/meshopt-decoder.mjs, meshoptimizer 1.3, WASM embedded), so
// there is no decoder download to stall: WASM compilation starts when
// this module loads, before the Start gate is even read, and the shell
// service worker precaches it with the rest of the bundle.
//
// If decoder init still fails (no WebAssembly, instantiation error),
// models fall back to the uncompressed originals under models/ on R2
// instead of the meshopt-compressed models-v2/ mirror, so the party
// renders for real rather than as stand-ins. The originals are larger
// (pusher especially), so the Title loading line says so truthfully.
import { MeshoptDecoder } from "./vendor/meshopt-decoder.mjs";

export { MeshoptDecoder };

export type DecoderState = "pending" | "ready" | "failed";

let state: DecoderState = MeshoptDecoder.supported ? "pending" : "failed";
let settling: Promise<boolean> | null = null;

export function decoderState(): DecoderState {
  return state;
}

/** True once decoder init has failed: load uncompressed originals. */
export function uncompressedFallback(): boolean {
  return state === "failed";
}

/**
 * Start (or join) decoder init. Resolves true when compressed models
 * can decode, false when the uncompressed fallback must be used.
 * Never rejects: failure is a routing decision, not a gate failure.
 */
export function preloadDecoder(): Promise<boolean> {
  if (!settling) {
    settling = (async () => {
      try {
        if (!MeshoptDecoder.supported) throw new Error("WebAssembly unavailable");
        await MeshoptDecoder.ready;
        state = "ready";
        return true;
      } catch (err) {
        state = "failed";
        console.error("[assets] bundled meshopt decoder failed; using uncompressed models", err);
        return false;
      }
    })();
  }
  return settling;
}

// Preload at bundle load, before/at the Start gate: Start never waits
// on a decoder fetch, only on the critical models themselves.
void preloadDecoder();

/**
 * Map a model path to the variant to load: the meshopt-compressed
 * models-v2/ mirror normally, the uncompressed models/ original when
 * the decoder failed. Query strings (cache bumps) stay on the URL.
 */
export function modelPath(url: string, fallback: boolean = uncompressedFallback()): string {
  if (!url.startsWith("/models/")) return url;
  return fallback ? url : `/models-v2/${url.slice("/models/".length)}`;
}
