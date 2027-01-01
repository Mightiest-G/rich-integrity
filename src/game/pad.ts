// Rich Integrity gamepad polling (findings F2: there was no gamepad code).
// Edge-detects buttons on the first connected standard pad and routes them
// through controls.ts. R3 recenters the camera (not R / not a ring action).
import { padDown, padUp, PAD, stickToRing, type ControlTarget } from "./controls.ts";
import { recenterOrbit } from "./sim.ts";

export function bindPad(get: () => ControlTarget): () => void {
  if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") return () => {};
  let raf = 0;
  let prev: boolean[] = [];
  let lastStick: number | null = null;
  const loop = () => {
    raf = requestAnimationFrame(loop);
    const pad = Array.from(navigator.getGamepads?.() ?? []).find((p) => p && p.connected) ?? null;
    if (!pad) {
      prev = [];
      return;
    }
    const now = pad.buttons.map((b) => b.pressed);
    for (let i = 0; i < now.length; i++) {
      if (now[i] && !prev[i]) {
        const s = get();
        // Round 17: R3 parity with the R key (round 16) — no recenter
        // behind Save/Load, the overwrite confirm, or the Title
        // start-new-run confirm, where Recenter itself is disabled.
        if (i === PAD.R3 && !s.contextLost && !s.saveMenu && s.saveConfirm === null && !document.querySelector("[data-start-confirm]") && (s.phase === "explore" || s.phase === "talk" || s.phase === "title" || s.phase === "choose" || s.phase === "enemy" || s.phase === "qte" || s.phase === "fieldqte")) recenterOrbit();
        else padDown(i, s);
      } else if (!now[i] && prev[i]) padUp(i, get());
    }
    prev = now;
    const s = get();
    const ring = s.phase === "choose" && !s.spellOpen && !s.saveMenu && !s.contextLost ? stickToRing(pad.axes[0] ?? 0, pad.axes[1] ?? 0) : null;
    if (ring !== null && ring !== lastStick) s.setRingFocus(ring);
    lastStick = ring;
  };
  raf = requestAnimationFrame(loop);
  return () => cancelAnimationFrame(raf);
}
