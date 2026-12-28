import { isActivatableTarget } from "./controls.ts";

const held = new Set<string>();
// Edge latch: a tap shorter than one frame (keydown + keyup between two
// polls, common when the game runs at a few FPS) still counts once.
const tapped = new Set<string>();
let probe: Set<string> | null = null;

const BLOCK = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Space",
]);

export function bindInput(): () => void {
  const down = (e: KeyboardEvent) => {
    // Space on a focused button is native activation, not a game key:
    // preventDefault here would cancel the button's click on keyup.
    if (e.code === "Space" && isActivatableTarget(e.target)) return;
    held.add(e.code);
    if (!e.repeat) tapped.add(e.code);
    if (BLOCK.has(e.code)) e.preventDefault();
  };
  const up = (e: KeyboardEvent) => {
    held.delete(e.code);
  };
  const blur = () => {
    held.clear();
    tapped.clear();
  };
  window.addEventListener("keydown", down);
  window.addEventListener("keyup", up);
  window.addEventListener("blur", blur);
  return () => {
    window.removeEventListener("keydown", down);
    window.removeEventListener("keyup", up);
    window.removeEventListener("blur", blur);
  };
}

export function down(code: string): boolean {
  if (probe) return probe.has(code);
  return held.has(code) || tapped.has(code);
}

/** Call once per frame after input has been read. */
export function consumeTaps() {
  tapped.clear();
}

export function anyDown(codes: string[]): boolean {
  return codes.some((c) => down(c));
}

/** QA probe. Empty list clears held keys and ignores the physical keyboard until the next call with keys, then `releaseProbe`. */
export function setProbe(codes: string[]) {
  probe = new Set(codes);
}

export function releaseProbe() {
  probe = null;
}

export function steerAxis(): number {
  let steer = 0;
  if (anyDown(["KeyA", "ArrowLeft"])) steer += 1;
  if (anyDown(["KeyD", "ArrowRight"])) steer -= 1;
  steer += -simJoyX();
  return Math.max(-1, Math.min(1, steer));
}

export function throttleAxis(): number {
  let t = 0;
  if (anyDown(["KeyW", "ArrowUp"])) t += 1;
  if (anyDown(["KeyS", "ArrowDown"])) t -= 1;
  t += simJoyY();
  return Math.max(-1, Math.min(1, t));
}

function simJoyX(): number {
  return joy.x;
}
function simJoyY(): number {
  return joy.y;
}

export const joy = { x: 0, y: 0 };
/** Right stick: x right, y up. Drives the orbit camera. */
export const look = { x: 0, y: 0 };
