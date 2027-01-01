// Rich Integrity battle controls (UI plan v0.8 build handoff, owner decisions Dec 5, 2026).
// Pure helpers so keyboard, gamepad and touch share one set of rules.
import type { Phase } from "./types.ts";

/** Regroup needs a 0.5 s hold (owner, Dec 5). A release before this does nothing. */
export const REGROUP_HOLD_MS = 500;

/** The five-segment ring, clockwise from the top. Halt and Dose are NOT ring segments. */
export const RING = ["abuse", "spells", "cover", "switch", "regroup"] as const;
export type RingId = (typeof RING)[number];
export const RING_LABELS: Record<RingId, string> = {
  abuse: "Abuse Now",
  spells: "Spells",
  cover: "Cover",
  switch: "Switch",
  regroup: "Regroup",
};
/** Keyboard chips on the desktop ring. Regroup is G (not R: R is field recenter, F17). */
export const RING_KEYS: Record<RingId, string> = { abuse: "1", spells: "2", cover: "3", switch: "4", regroup: "G" };

export const KEY_DOSE = "KeyQ";
export const KEY_REGROUP = "KeyG";

/** Standard Gamepad mapping (W3C "standard" layout). */
export const PAD = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, START: 9, R3: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15 } as const;

export type HoldSource = "key" | "pad" | "touch";

export type Hold = {
  start: (src: HoldSource) => void;
  end: (src: HoldSource) => void;
  cancel: () => void;
  active: () => HoldSource | null;
};

/** A press-and-hold that fires once after `ms`. Releasing (end) before then cancels it. */
export function createHold(opts: {
  ms: number;
  fire: (src: HoldSource) => void;
  schedule: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
  onChange?: (src: HoldSource | null) => void;
}): Hold {
  let src: HoldSource | null = null;
  let handle: unknown = null;
  const reset = () => {
    if (handle !== null) opts.clear(handle);
    handle = null;
    src = null;
    opts.onChange?.(null);
  };
  return {
    start(s) {
      if (src) return;
      src = s;
      opts.onChange?.(s);
      handle = opts.schedule(() => {
        const who = src;
        handle = null;
        src = null;
        opts.onChange?.(null);
        if (who) opts.fire(who);
      }, opts.ms);
    },
    end(s) {
      if (src === s) reset();
    },
    cancel: reset,
    active: () => src,
  };
}

/** What a battle/menu control needs from the store. */
export type ControlTarget = {
  phase: Phase;
  /** Round 21: gameplay keys/pad held while graphics context lost. */
  contextLost?: boolean;
  spellOpen: boolean;
  saveMenu: "title" | "halted" | null;
  saveConfirm: number | null;
  ringFocus: number;
  togglePause: () => void;
  usePotion: () => void;
  abuse: () => void;
  openSpells: () => void;
  closeSpells: () => void;
  cover: () => void;
  skip: () => void;
  holdRegroupStart: (src: HoldSource) => void;
  holdRegroupEnd: (src: HoldSource) => void;
  closeSaveLoad: () => void;
  cancelSaveConfirm: () => void;
  setRingFocus: (i: number) => void;
  /** Spells list focus for the gamepad (GM review F1) */
  spellFocus: number;
  moveSpellFocus: (dir: 1 | -1) => void;
  castFocusedSpell: () => void;
  cycleTarget: (dir: 1 | -1) => void;
  advanceTalk: () => void;
  answerQte: (digit: number) => void;
  interact: () => void;
  fire: () => void;
};

export function canAct(s: Pick<ControlTarget, "phase" | "spellOpen" | "saveMenu" | "contextLost">): boolean {
  return s.phase === "choose" && !s.spellOpen && !s.saveMenu && !s.contextLost;
}

/** Esc / Start / B as "back": close the overwrite confirm, then the save
 *  screen, then the spells list. Returns true when it handled the press.
 *  (Esc in the spells list used to pause instead of exiting the list;
 *  gamepad B already exited it.) */
export function menuBack(s: ControlTarget): boolean {
  if (s.saveConfirm !== null) {
    s.cancelSaveConfirm();
    return true;
  }
  if (s.saveMenu) {
    s.closeSaveLoad();
    return true;
  }
  if (s.phase === "choose" && s.spellOpen) {
    s.closeSpells();
    return true;
  }
  return false;
}

/** Keys a browser uses to activate a focused control natively. */
export function isNativeActivationKey(code: string): boolean {
  return code === "Space" || code === "Enter" || code === "NumpadEnter";
}

/**
 * True when the event target is (or sits inside) a control the browser
 * activates itself on Enter/Space: a real <button>, a link, a form field,
 * or an element the UI marked data-native-activate (the battle ring
 * segments, which handle the key themselves). The global key handlers must
 * leave those keys alone — preventDefault + blur (the old code) made every
 * focused button dead to keyboard and screen-reader users.
 */
export function isActivatableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    closest?: (selector: string) => unknown;
    tagName?: string;
    isContentEditable?: boolean;
  };
  if (el.isContentEditable) return true;
  if (typeof el.closest === "function") {
    return Boolean(
      el.closest(
        "button, a[href], input, select, textarea, [contenteditable='true'], [data-native-activate]",
      ),
    );
  }
  const tag = (el.tagName ?? "").toUpperCase();
  return tag === "BUTTON" || tag === "A" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA";
}

/** Keyboard keydown for the new binds. Returns true when it handled the key. */
export function keyDown(code: string, repeat: boolean, s: ControlTarget): boolean {
  if (repeat) return false;
  if (code === "Escape") {
    if (!menuBack(s)) s.togglePause();
    return true;
  }
  if (!canAct(s)) return false;
  if (code === KEY_DOSE) {
    s.usePotion();
    return true;
  }
  if (code === KEY_REGROUP) {
    s.holdRegroupStart("key");
    return true;
  }
  return false;
}

export function keyUp(code: string, s: ControlTarget): void {
  if (code === KEY_REGROUP) s.holdRegroupEnd("key");
}

export function activateRing(id: RingId, s: ControlTarget): void {
  if (id === "abuse") s.abuse();
  else if (id === "spells") s.openSpells();
  else if (id === "cover") s.cover();
  else if (id === "switch") s.skip();
  // regroup is never a tap: it only starts a hold
}

/** Left stick angle (x right, y down, as the Gamepad API reports) to a ring index. */
export function stickToRing(x: number, y: number, dead = 0.6): number | null {
  if (Math.hypot(x, y) < dead) return null;
  const deg = (Math.atan2(x, -y) * 180) / Math.PI; // 0 = up, clockwise
  return Math.round(((deg + 360) % 360) / 72) % RING.length;
}

const QTE_DPAD: Record<number, number> = { [PAD.UP]: 1, [PAD.RIGHT]: 2, [PAD.DOWN]: 3, [PAD.LEFT]: 4 };

/** Gamepad button press (edge). */
export function padDown(button: number, s: ControlTarget): void {
  if (button === PAD.START) {
    if (!menuBack(s)) s.togglePause();
    return;
  }
  if (button === PAD.B) {
    if (menuBack(s)) return;
    if (s.phase === "choose" && s.spellOpen) s.closeSpells();
    return;
  }
  if (s.saveMenu || s.contextLost) return; // round 21: START/B menu-back above stay live as exits
  // Spells list (GM review F1): D-pad up/down moves the focus, A casts the focused spell, B backs out.
  if (s.phase === "choose" && s.spellOpen) {
    if (button === PAD.DOWN || button === PAD.RIGHT) s.moveSpellFocus(1);
    else if (button === PAD.UP || button === PAD.LEFT) s.moveSpellFocus(-1);
    else if (button === PAD.A) s.castFocusedSpell();
    return;
  }
  if ((s.phase === "qte" || s.phase === "fieldqte") && QTE_DPAD[button]) {
    s.answerQte(QTE_DPAD[button]);
    return;
  }
  if (s.phase === "talk" && button === PAD.A) {
    s.advanceTalk();
    return;
  }
  if (s.phase === "explore") {
    if (button === PAD.A) s.interact();
    if (button === PAD.X) s.fire();
    return;
  }
  if (!canAct(s)) return;
  if (button === PAD.Y) return s.usePotion();
  if (button === PAD.LB) return s.cycleTarget(-1);
  if (button === PAD.RB) return s.cycleTarget(1);
  if (button === PAD.RIGHT || button === PAD.DOWN) return s.setRingFocus((s.ringFocus + 1) % RING.length);
  if (button === PAD.LEFT || button === PAD.UP) return s.setRingFocus((s.ringFocus + RING.length - 1) % RING.length);
  if (button === PAD.A) {
    const id = RING[s.ringFocus] ?? "abuse";
    if (id === "regroup") s.holdRegroupStart("pad");
    else activateRing(id, s);
  }
}

export function padUp(button: number, s: ControlTarget): void {
  if (button === PAD.A) s.holdRegroupEnd("pad");
}
