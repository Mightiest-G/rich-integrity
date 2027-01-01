import { create } from "zustand";
import { isMusicMuted, isSfxMuted, onAudioFallback, playSfx, setMusicMuted, setSfxMuted } from "./audio.ts";
import {
  assetGateOpen,
  chooseDegraded,
  freshAssetGate,
  reportAssetFailed,
  reportAssetLoaded,
  retryAssetGate,
  type AssetGate,
  type CriticalAssetId,
} from "./assetGate.ts";
import {
  blocked,
  EMPTY_FLAGS,
  ENCOUNTERS,
  HERO_ORDER,
  JOKES,
  LAB_TALK,
  ORDER,
  SKILLS,
  skillsFor,
  SPOTS,
  TALKS,
} from "./data.ts";
import { arenaPoint, clearSimTimers, comboRun, COMBO_TURN_MS, emitComboContact, playAct, PUSHER_COMBO, PUSHER_COMBO_AT, PUSHER_COMBO_MS, resetSim, sim, simAfter, timerFramesReady } from "./sim.ts";
import { createHold, REGROUP_HOLD_MS, RING, type HoldSource } from "./controls.ts";
import {
  hasAnySave,
  isSlot,
  LEGACY_KEY,
  listSaves,
  migrateLegacy,
  newestSave,
  readAtDetailed,
  saveNotices,
  writeAuto,
  writeSlot,
  type Save,
  type SaveRows,
  type SaveWhere,
} from "./saves.ts";
import {
  enemyBuild,
  heroFighter,
  heroStats,
  spellCost,
  strike,
  tickBuffs,
  xpToNext,
} from "./stats.ts";
import type {
  Dose,
  Fighter,
  Flags,
  FloatText,
  HeroId,
  HeroState,
  Items,
  Phase,
  RegionId,
  TalkLine,
} from "./types.ts";

const TRIAL_MS = 20 * 60 * 1000;
export const ITEM_CAP = 99;
/** Every item gain goes through here: counts used to pass 99 in-game and
 *  only clamp back on save-load, so the HUD lied about what you kept. */
export function gainItem(items: Items, kind: keyof Items, n = 1): Items {
  return { ...items, [kind]: Math.min(ITEM_CAP, items[kind] + n) };
}
const FULL_MS = 300 * 60 * 1000;

function click() {
  playSfx("Lever Pull Clunk", "ui", 0.42);
}

function foeDown(target: Fighter) {
  if (target.side !== "enemy" || target.vigor > 0 || target.boss) return;
  const k = target.kind;
  if (k === "imp" || k === "spore") playSfx(Math.random() < 0.55 ? "Spore Imp Death Pop" : "Spore Imp Scream");
  else if (k === "knight") playSfx("Skeleton Bone Break");
  else if (k === "specter" || k === "minion") playSfx("Ghost Moan");
  else playSfx("Monster Growl");
}

/** One attack clip per foe. None of these is that foe's death sound, a boss-phase cue, or an explore-spot clip. */
const FOE_ATTACK: Record<string, string> = {
  imp: "Spore Imp Squeak",
  spore: "Spider Crawl",
  frog: "Lava Bubble",
  sprite: "Bat Wings Flutter",
  wolf: "Mountain Wind Howl",
  knight: "Knight Sword Draw",
  specter: "Zombie Growl Castle",
  minion: "Wind Castle Halls",
  "fungal-beast": "Earthquake Rumble",
  "wind-spirit": "Dragon Wing Flap",
  lord: "Thunder Castle",
};
/** Party member hits 0 vigor. Not Defeat Stinger (that is the wipe). */
const PARTY_DOWN = "Armor Clank Walk";
/** Slash1-5 of Pusher's Attack, same Katana Slash file at a different rate each cut. */
const PUSHER_SLASH_RATE = [0.8, 0.96, 1.12, 1.28, 0.68];

function spellCue(id: string) {
  const name: Record<string, string> = {
    waltz: "Magic Cast Chime",
    dad: "Warden Shotgun Blast",
    scourge: "Fireball Cast",
    barrage: "Warden Pistol Shot",
    pierce: "Warden Pistol Shot",
    wrath: "Lightning Bolt Zap",
    half: "Katana Slash",
    charger: "Katana Unsheathe",
    surge: "Katana Sheathe",
    elemental: "Magic Cast Chime",
    dance: "Pusher Katana Combo",
    fury: "Pusher Katana Combo",
    trouble: "Thunder Hammer Slam",
    tonic: "Healing Spell Chime",
    fortify: "Shield Block",
    ant: "Magic Cast Chime",
    pound: "Thunder Hammer Slam",
    shield: "Shield Block",
  };
  const clip = name[id];
  if (clip) playSfx(clip, id === "tonic" ? "heal" : "ui");
}

export type GameStore = {
  phase: Phase;
  pausedFrom: Phase;
  region: RegionId;
  dose: Dose;
  durationMs: number;
  remainingMs: number;
  party: Record<HeroId, HeroState>;
  items: Items;
  flags: Flags;
  defeated: string[];
  marks: string[];
  contrast: boolean;
  /** music and effects mute separately and persist (audio.ts prefs) */
  musicMuted: boolean;
  sfxMuted: boolean;
  /** set once when a music/SFX file fails and synth stand-ins take over */
  audioNotice: string | null;
  dismissAudioNotice: () => void;
  dismissAssetsError: () => void;
  /** damaged/repaired save rows, announced on the save screen */
  saveNotices: string[];
  /** true while a hidden tab's auto-pause is in effect (manual pause is not) */
  autoPaused: boolean;
  setTabHidden: (hidden: boolean) => void;
  /** Round 19: WebGL context loss lives in the store so its banner
   * stacks with the assets/audio banners, joins the modal trap, and
   * blocks Resume — round 18 kept it local to Game.tsx, overlapping
   * the banner column and letting Halted Resume unpause the watch
   * onto a black canvas. */
  contextLost: boolean;
  restoreStalled: boolean;
  setContextLost: (lost: boolean, stalled?: boolean) => void;
  /** critical-asset gate (party GLBs): Start, Load, game-over
   * Retry and the watch timer stay gated until every critical asset has
   * loaded or the player explicitly chooses stand-ins after a failure */
  assetsGate: AssetGate;
  /** derived from assetsGate, kept as a plain boolean for the UI/timer */
  assetsReady: boolean;
  /** last asset failure, shown with Retry / stand-ins affordances */
  assetsError: string | null;
  /** bumped by the Retry button; scene loaders key off it */
  assetsRetry: number;
  reportCriticalLoaded: (id: CriticalAssetId, generation: number) => void;
  reportCriticalFailed: (id: CriticalAssetId, generation: number) => void;
  /** explicit degraded choice: play with stand-ins for failed critical assets */
  playWithStandIns: () => void;
  setAssetsError: (msg: string | null) => void;
  retryAssets: () => void;
  /** bundled decoder init failed: uncompressed originals are loading
   * instead (slower); the Title loading line says so */
  decoderFallback: boolean;
  setDecoderFallback: (on: boolean) => void;
  /** accessibility: longer QTE reaction window */
  qteExtended: boolean;
  toggleQteExtended: () => void;
  talk: TalkLine[];
  talkIndex: number;
  afterTalk: "explore" | "success" | null;
  toast: string | null;
  toastSeq: number;
  fighters: Fighter[];
  queue: string[];
  encounterId: string | null;
  targetId: string | null;
  spellOpen: boolean;
  chain: number;
  log: string[];
  floats: FloatText[];
  qteDigit: number;
  /** bumps for every new prompt; the UI reports it back via qteShown() */
  qteSeq: number;
  qteShown: (seq: number) => void;
  /** short post-fight summary */
  victory: { xp: number; items: string[]; levels: string[]; foes: string } | null;
  dismissVictory: () => void;
  field: { id: string; step: number; steps: number; digit: number } | null;
  shield: number;
  shieldTurns: number;
  lordTurns: number;
  summoned: boolean;
  escalated: boolean;
  failReason: "wipe" | "timer";
  joke: string;
  crackSeen: number;
  hasSave: boolean;
  /** save/load screen: opened from Title (load only) or from Halted (save + load) */
  saveMenu: "title" | "halted" | null;
  saveSel: number;
  saveConfirm: number | null;
  saves: SaveRows;
  openSaveLoad: (from: "title" | "halted") => void;
  closeSaveLoad: () => void;
  selectSlot: (slot: number) => void;
  requestSave: (slot: number) => void;
  confirmOverwrite: () => void;
  cancelSaveConfirm: () => void;
  loadFrom: (where: SaveWhere) => void;
  /** battle ring focus (pad), 0-4 clockwise from Abuse Now */
  ringFocus: number;
  setRingFocus: (i: number) => void;
  spellFocus: number;
  moveSpellFocus: (dir: 1 | -1) => void;
  castFocusedSpell: () => void;
  cycleTarget: (dir: 1 | -1) => void;
  /** Regroup 0.5 s hold in progress (key, pad or touch) */
  regroupHold: HoldSource | null;
  holdRegroupStart: (src: HoldSource) => void;
  holdRegroupEnd: (src: HoldSource) => void;
  boot: () => void;
  start: (dose: Dose) => void;
  continueSave: () => void;
  interact: () => void;
  fire: () => void;
  advanceTalk: () => void;
  togglePause: () => void;
  toggleContrast: () => void;
  toggleMusicMute: () => void;
  toggleSfxMute: () => void;
  manualSave: (slot: number) => void;
  toTitle: () => void;
  retry: () => void;
  abuse: () => void;
  openSpells: () => void;
  closeSpells: () => void;
  cast: (skillId: string) => void;
  cover: () => void;
  skip: () => void;
  flee: () => void;
  usePotion: () => void;
  useAntidote: () => void;
  pickTarget: (id: string) => void;
  answerQte: (digit: number) => void;
  tick: (dt: number) => void;
};

let floatSeq = 1;
let qteSeq = 0;
/** fighters who have had their turn this round (see markActed) */
const acted = new Set<string>();
/** Reaction window, counted from when the prompt is visible (GDD says 0.8s;
 *  widened for readability, playtest found 0.8s unreachable). */
export const QTE_MS = 1400;
export const QTE_EXTENDED_MS = 4000;
const QTE_EXTENDED_KEY = "ri-qte-extended";
function qteWindowMs(extended: boolean) {
  return extended ? QTE_EXTENDED_MS : QTE_MS;
}
const QTE_FRAMES = 12;

const TRIPPY_SKILL_MOVES: Record<string, [string, number]> = {
  trouble: ["Punch2", 1050],
  pound: ["Pound", 950],
  ant: ["GlowPunch", 900],
};
let timers: number[] = [];
let kickoffTurn = () => {};
/** finishes a held player turn (Pusher's combo) if a pause cancelled its timer */
let holdDone: (() => void) | null = null;

function later(fn: () => void, ms: number) {
  const id = window.setTimeout(() => {
    timers = timers.filter((t) => t !== id);
    fn();
  }, ms);
  timers.push(id);
}

/** Wall timer that also waits for painted frames: at sub-1fps the plain
 *  720ms enemy timer fired between frames, so the turn resolved unseen.
 *  Re-arms in short slices until at least 2 frames have painted. Pausing
 *  clears it like any wall timer; resume re-arms the enemy turn. */
function laterAfterFrames(fn: () => void, ms: number) {
  const frames0 = sim.frames;
  const check = () => {
    // Round 22: frames keep counting in the DOM loop while the
    // context is lost, so a painted-frames check alone let the
    // enemy/wrath turn resolve unseen behind the banner.
    if (useGame.getState().contextLost) later(check, 200);
    else if (timerFramesReady(sim.frames - frames0)) fn();
    else later(check, 200);
  };
  later(check, ms);
}

// UI-only timers (toast/float expiry, QTE fallback) that combat's
// clearTimers() must not cancel; cancelling them left toasts and damage
// numbers on screen forever.
function uiLater(fn: () => void, ms: number) {
  window.setTimeout(fn, ms);
}

function clearTimers() {
  clearWallTimers();
  clearSimTimers();
}

/** Wall-clock timers only. Pausing uses this, NOT clearTimers(): the sim
 *  timers carry Pusher's remaining combo cuts and the turn hold, and the
 *  sim clock freezes while paused (scene Driver), so the string resumes
 *  exactly where it stopped instead of cancelling its remaining hits. */
function clearWallTimers() {
  timers.forEach((t) => window.clearTimeout(t));
  timers = [];
}

/** The live QTE reaction window for one prompt (qteSeq). Pausing captures
 *  the remaining time and resuming spends only that remainder — the old
 *  remount-restarts-the-window behaviour let a player pause on every
 *  prompt, read the digit at leisure, and resume with a fresh window. */
let qteWindow: {
  seq: number;
  deadline: number;
  remaining: number | null;
  frames0: number;
  framesElapsed: number;
} | null = null;

function pauseQteWindow() {
  if (!qteWindow || qteWindow.remaining !== null) return;
  qteWindow.remaining = Math.max(0, qteWindow.deadline - Date.now());
  qteWindow.framesElapsed = sim.frames - qteWindow.frames0;
}

function freshParty(flags: Flags): Record<HeroId, HeroState> {
  const party = {} as Record<HeroId, HeroState>;
  for (const id of HERO_ORDER) {
    const s = heroStats(id, 5, flags);
    party[id] = { level: 5, xp: 0, vigor: s.vigorMax, div: s.divMax };
  }
  return party;
}

function crackOf(remaining: number, duration: number) {
  const p = remaining / Math.max(1, duration);
  if (p <= 0.1) return 4;
  if (p <= 0.25) return 3;
  if (p <= 0.5) return 2;
  if (p <= 0.75) return 1;
  return 0;
}

let preciseRemaining: number | null = null;

export const useGame = create<GameStore>((set, get) => {
  function snapshot(pos = true): Save {
    const s = get();
    // Mid-battle (paused) the fighters carry the live vigor/div; s.party is
    // the stale pre-battle copy. Saving the stale copy was a free full heal
    // on load (save-scum escape), so a battle save writes live health.
    const live = s.fighters.some((f) => f.side === "party") ? copyBack(s.fighters) : s.party;
    return {
      v: 1,
      region: s.region,
      party: {
        warden: { ...live.warden },
        pusher: { ...live.pusher },
        trippy: { ...live.trippy },
      },
      items: { ...s.items },
      flags: { ...s.flags },
      defeated: [...s.defeated],
      marks: [...s.marks],
      remainingMs: s.remainingMs,
      durationMs: s.durationMs,
      dose: s.dose,
      x: pos ? sim.x : 0,
      z: pos ? sim.z : 11,
      yaw: pos ? sim.yaw : 0,
      contrast: s.contrast,
    };
  }

  // System checkpoints (start(), after the Lord) write only the autosave row.
  function checkpoint(atEntrance = false) {
    const save = snapshot(!atEntrance);
    if (atEntrance) {
      save.x = 0;
      save.z = 11;
      save.yaw = 0;
    }
    writeAuto(save);
    set({ hasSave: true, saves: listSaves() });
  }

  const regroupHold = createHold({
    ms: REGROUP_HOLD_MS,
    schedule: (fn, ms) => window.setTimeout(fn, ms),
    clear: (h) => window.clearTimeout(h as number),
    onChange: (src) => set({ regroupHold: src }),
    fire: () => {
      const s = get();
      if (s.phase === "choose" && !s.spellOpen && !s.saveMenu && !s.contextLost) s.flee(); // round 22 belt: cancel-on-loss already ran
    },
  });

  /** The Spells list for whoever's turn it is (same list and order as the Spells panel). */
  function spellList(s: GameStore) {
    const me = s.fighters.find((f) => f.id === s.queue[0]);
    if (!me || me.side !== "party") return [];
    return skillsFor(me.kind as HeroId, me.level, false);
  }

  function applySave(save: Save) {
    resetSim(save.x, save.z, save.yaw);
    preciseRemaining = save.remainingMs;
    acted.clear();
    set({
      phase: "explore",
      pausedFrom: "explore",
      region: save.region,
      party: {
        warden: { ...save.party.warden },
        pusher: { ...save.party.pusher },
        trippy: { ...save.party.trippy },
      },
      items: { ...save.items },
      flags: { ...EMPTY_FLAGS, ...save.flags },
      defeated: [...save.defeated],
      marks: [...save.marks],
      remainingMs: save.remainingMs,
      durationMs: save.durationMs,
      dose: save.dose,
      contrast: save.contrast,
      talk: [],
      talkIndex: 0,
      afterTalk: null,
      toast: "Checkpoint.",
      fighters: [],
      queue: [],
      encounterId: null,
      targetId: null,
      spellOpen: false,
      chain: 0,
      log: [],
      floats: [],
      victory: null,
      field: null,
      shield: 0,
      shieldTurns: 0,
      lordTurns: 0,
      summoned: false,
      escalated: false,
      crackSeen: crackOf(save.remainingMs, save.durationMs),
      hasSave: true,
      autoPaused: false,
      saveMenu: null,
      saveConfirm: null,
      failReason: "wipe",
      joke: JOKES[save.region],
    });
  }

  function say(lines: TalkLine[], after: "explore" | "success" = "explore") {
    set({ phase: "talk", talk: lines, talkIndex: 0, afterTalk: after });
  }

  function pushLog(text: string) {
    set((s) => ({ log: [...s.log, text].slice(-5) }));
  }

  function float(text: string, tone: FloatText["tone"], target?: string) {
    const id = floatSeq++;
    set((s) => ({ floats: [...s.floats, { id, text, tone, target }].slice(-4) }));
    // Round 23: damage numbers expired unseen behind the context
    // banner / Save-Load / Halted (toast already deferred; floats
    // did not). Defer-loop like the toast instead of vanishing.
    const expireFloat = () => {
      const st = get();
      if (st.contextLost || st.saveMenu || st.phase === "pause" || (typeof document !== "undefined" && document.hidden)) { uiLater(expireFloat, 1100); return; } // round 25: + hidden tab (toast got it round 24, floats did not)
      set((s) => ({ floats: s.floats.filter((f) => f.id !== id) }));
    };
    uiLater(expireFloat, 1100);
  }

  function note(text: string) {
    // Round 24: identical repeat toast ("Nothing here." twice)
    // never re-armed expiry — seq makes each note a new toast.
    set((s) => ({ toast: text, toastSeq: s.toastSeq + 1 }));
  }

  function living(fs: Fighter[], side?: Fighter["side"]) {
    return fs.filter((f) => f.vigor > 0 && (!side || f.side === side));
  }

  function current(s = get()): Fighter | undefined {
    return s.fighters.find((f) => f.id === s.queue[0]);
  }

  function syncQueue(fs: Fighter[], queue: string[]) {
    const alive = new Set(living(fs).map((f) => f.id));
    const next = queue.filter((id) => alive.has(id));
    for (const f of living(fs)) if (!next.includes(f.id)) next.push(f.id);
    return next;
  }

  function copyBack(fs: Fighter[]) {
    const party = { ...get().party };
    for (const id of HERO_ORDER) {
      const f = fs.find((x) => x.id === id);
      if (!f) continue;
      const hero = { ...party[id], vigor: Math.max(0, f.vigor), div: Math.max(0, f.div) };
      // Omit poison at zero so saves stay field-for-field with old ones.
      if (f.poison > 0) hero.poison = f.poison; else delete hero.poison;
      party[id] = hero;
    }
    return party;
  }

  function grantXp(amount: number): string[] {
    const flags = get().flags;
    const party = { ...get().party };
    const notes: string[] = [];
    for (const id of HERO_ORDER) {
      const hero = { ...party[id] };
      hero.xp += amount;
      let guard = 0;
      while (hero.xp >= xpToNext(hero.level) && hero.level < 50 && guard++ < 8) {
        hero.xp -= xpToNext(hero.level);
        const before = heroStats(id, hero.level, flags);
        hero.level += 1;
        const after = heroStats(id, hero.level, flags);
        hero.vigor = Math.min(after.vigorMax, hero.vigor + (after.vigorMax - before.vigorMax));
        hero.div = Math.min(after.divMax, hero.div + (after.divMax - before.divMax));
        notes.push(`${id === "warden" ? "Warden" : id === "pusher" ? "Pusher S" : "Trippy"} reaches level ${hero.level}.`);
      }
      party[id] = hero;
    }
    const marks = new Set(get().marks);
    if (HERO_ORDER.some((id) => party[id].level >= 50)) marks.add("Level 50");
    set({ party, marks: [...marks] });
    if (notes.length) playSfx("Level Up Chime");
    return notes;
  }

  function endFight(win: boolean) {
    clearTimers();
    const s = get();
    if (!win) {
      playSfx("Defeat Stinger");
      set({
        phase: "gameover",
        toast: null,
        floats: [],
        failReason: "wipe",
        joke: JOKES[s.region],
        party: copyBack(s.fighters),
        shield: 0,
        shieldTurns: 0,
        lordTurns: 0,
        summoned: false,
        escalated: false,
        spellOpen: false,
        chain: 0,
      });
      return;
    }
    const xp = s.fighters
      .filter((f) => f.side === "enemy")
      .reduce((sum, f) => sum + 10 + f.level * 8 + (f.boss ? 100 : f.mini ? 50 : 0), 0);
    const party = copyBack(s.fighters);
    const defeated = s.encounterId && !s.defeated.includes(s.encounterId) ? [...s.defeated, s.encounterId] : s.defeated;
    const marks = new Set(s.marks);
    sim.safeUntil = performance.now() + 1400;
    sim.z = Math.min(12, sim.z + 2.6);
    sim.snap = true;
    if (s.encounterId === "c-lord") {
      marks.add("Lord defeated");
      marks.add("Dose delivered");
      playSfx("Boss Defeat Fanfare");
      playSfx("Boss Roar Castle");
      set({ party, defeated, marks: [...marks], phase: "success", fighters: [], queue: [], encounterId: null, targetId: null, shield: 0, shieldTurns: 0, lordTurns: 0, summoned: false, escalated: false, spellOpen: false, chain: 0 });
      grantXp(xp);
      say(
        [
          { speaker: "Warden", text: "Dad, I got the medicine!" },
          { speaker: "Walter", text: "The cough catches, then gives way to a deeper breath. The watch keeps a kinder time." },
        ],
        "success",
      );
      checkpoint(false);
      return;
    }
    // drops: GDD 5.1 fungal beast -> antidote herb; 5.3 wind spirit -> castle map
    const items = { ...s.items };
    const got: string[] = [];
    if (s.encounterId === "f-beast") {
      items.antidote = Math.min(ITEM_CAP, items.antidote + 1);
      got.push("Antidote herb");
    } else if (s.encounterId === "g-spirit") {
      got.push("Castle map");
    }
    if (Math.random() < 0.35 || s.fighters.some((f) => f.side === "enemy" && f.mini)) {
      items.potion = Math.min(ITEM_CAP, items.potion + 1);
      got.push("Potion");
    }
    const foes = s.fighters.filter((f) => f.side === "enemy").map((f) => f.name);
    set({
      party,
      defeated,
      marks: [...marks],
      items,
      phase: "explore",
      fighters: [],
      queue: [],
      spellOpen: false,
      encounterId: null,
      targetId: null,
      shield: 0,
      shieldTurns: 0,
      lordTurns: 0,
      summoned: false,
      escalated: false,
      chain: 0,
      floats: [],
    });
    const levels = grantXp(xp);
    // shown (and timed) by the Victory card once the party is back in
    // explore; round 26: the fanfare plays from the card itself so a
    // hidden/lost victory replays it on return instead of dropping it
    set({ victory: { xp, items: got, levels, foes: [...new Set(foes)].join(", ") } });
  }

  function checkEnd(): boolean {
    const fs = get().fighters;
    if (!living(fs, "party").length) {
      endFight(false);
      return true;
    }
    if (!living(fs, "enemy").length) {
      endFight(true);
      return true;
    }
    return false;
  }

  function beginTurn() {
    holdDone = null;
    if (checkEnd()) return;
    let guard = 0;
    while (guard++ < 14) {
      const s = get();
      const fs = s.fighters.map((f) => ({ ...f, buffs: f.buffs.map((b) => ({ ...b })) }));
      const queue = syncQueue(fs, [...s.queue]);
      const me = fs.find((f) => f.id === queue[0]);
      if (!me) {
        endFight(true);
        return;
      }
      if (me.vigor <= 0) {
        queue.push(queue.shift()!);
        set({ fighters: fs, queue });
        continue;
      }
      if (me.poison > 0) {
        const before = me.vigor;
        const dmg = Math.max(6, Math.round(me.vigorMax * 0.04));
        me.vigor = Math.max(0, me.vigor - dmg);
        me.poison -= 1;
        pushLog(`${me.name} suffers ${dmg} from the Lord's poison.`);
        float(`-${dmg}`, "hurt", me.id);
        playSfx("Enemy Stagger Groan", "hurt");
        if (me.side === "party" && before > 0 && me.vigor <= 0) playSfx(PARTY_DOWN, "hurt");
      }
      if (me.burn > 0) {
        const before = me.vigor;
        const dmg = Math.max(4, Math.round(me.vigorMax * 0.03));
        me.vigor = Math.max(0, me.vigor - dmg);
        me.burn -= 1;
        pushLog(`${me.name} burns for ${dmg}.`);
        if (me.side === "party" && before > 0 && me.vigor <= 0) playSfx(PARTY_DOWN, "hurt");
      }
      if (me.vigor <= 0) {
        queue.push(queue.shift()!);
        set({ fighters: fs, queue });
        continue;
      }
      if (me.stun > 0) {
        me.stun -= 1;
        tickBuffs(me);
        queue.push(queue.shift()!);
        set({ fighters: fs, queue });
        pushLog(`${me.name} is dazed and loses the moment.`);
        continue;
      }
      if (me.side === "party" && fs.some((f) => f.aura && f.vigor > 0 && f.side === "party")) {
        const heal = Math.max(1, Math.round(me.vigorMax * 0.05));
        me.vigor = Math.min(me.vigorMax, me.vigor + heal);
      }
      let shield = s.shield;
      let shieldTurns = s.shieldTurns;
      if (me.side === "party" && shieldTurns > 0) {
        shieldTurns -= 1;
        if (shieldTurns <= 0) shield = 0;
      }
      const enemies = living(fs, "enemy");
      const targetId = enemies.some((e) => e.id === s.targetId) ? s.targetId : enemies[0]?.id ?? null;
      set({ fighters: fs, queue, shield, shieldTurns, targetId, spellOpen: false });
      if (me.side === "enemy") {
        if (me.boss) {
          sLord(me, fs, queue);
        }
        set({ fighters: fs, queue, phase: "enemy", shield, shieldTurns, targetId });
        laterAfterFrames(() => {
          if (get().phase === "enemy") runEnemy();
        }, 720);
        return;
      }
      if (me.kind === "warden" && me.channel) {
        set({ phase: "enemy" });
        laterAfterFrames(() => {
          if (get().phase === "enemy") releaseWrath();
        }, 480);
        return;
      }
      set({ phase: "choose" });
      return;
    }
  }

  function sLord(lord: Fighter, fs: Fighter[], queue: string[]) {
    const s = get();
    const lordTurns = s.lordTurns + 1;
    let summoned = s.summoned;
    let escalated = s.escalated;
    if (lordTurns % 5 === 0) {
      const heal = Math.round(lord.vigorMax * 0.08);
      lord.vigor = Math.min(lord.vigorMax, lord.vigor + heal);
      pushLog(`The Lord drinks. +${heal} vigor.`);
      playSfx("Healing Spell Chime", "heal");
    }
    if (!summoned && lord.vigor / lord.vigorMax <= 0.7) {
      summoned = true;
      const minion = enemyBuild("minion", Math.max(12, lord.level - 6), "-summon");
      fs.push(minion);
      queue.splice(1, 0, minion.id);
      pushLog("At seventy percent he spills a wraith onto the floor.");
      playSfx("Boss Phase Change");
    }
    if (!escalated && lord.vigor / lord.vigorMax <= 0.3) {
      escalated = true;
      lord.buffs = [...lord.buffs, { id: "rage", turns: 99, atk: 0.3, def: 0, agi: 0.15, pre: 0 }];
      pushLog("The pattern breaks. He is faster, and angrier.");
      playSfx("Dragon Roar Deep");
    }
    set({ lordTurns, summoned, escalated });
  }

  function afterPlayer(actedId: string) {
    const s = get();
    if (checkEnd()) return;
    const fs = s.fighters;
    const boss = fs.find((f) => f.boss && f.vigor > 0);
    const actor = fs.find((f) => f.id === actedId);
    if (boss && actor?.kind === "trippy") {
      for (const ally of fs) {
        if (ally.side === "party" && ally.vigor > 0) ally.poison = Math.max(ally.poison, 3);
      }
      pushLog("The Lord answers Trippy with a sweet poison.");
      playSfx("Ghost Whisper");
    }
    const allies = living(fs, "party");
    if (allies.length > 1) {
      const digit = 1 + Math.floor(Math.random() * 4);
      qteSeq += 1;
      set({ phase: "qte", qteDigit: digit, qteSeq });
      // the real window starts in qteShown() once the prompt has painted;
      // this is only a fallback if the UI never mounts
      const fallback = () => {
        // Only if the prompt never painted: once qteShown() ran, its
        // frame-aware window owns expiry — at sub-1fps 12 painted frames
        // outlast this wall fallback, which used to fail the chain unseen.
        // Round 22: held (pause/context/save) is not "never painted" —
        // defer instead of failing the chain unseen.
        const st = get();
        if (st.phase === "qte" && !qteWindow) {
          if (st.contextLost || st.saveMenu || (typeof document !== "undefined" && document.hidden)) later(fallback, 800); // round 25: + hidden
          else failChain();
        } else if (st.phase === "pause" && st.pausedFrom === "qte" && !qteWindow) later(fallback, 800);
      };
      later(fallback, qteWindowMs(get().qteExtended) + 15000);
      return;
    }
    rotate();
    beginTurn();
  }

  // GDD 3.3: Agility order; a chain hands the *next* ally a turn. Track who
  // has acted this round so a chain can't loop back to someone who already
  // went (T chains -> Warden again, before the enemy ever moved).
  function markActed(id: string | undefined, fs: Fighter[]) {
    if (!id) return;
    acted.add(id);
    const alive = living(fs);
    if (alive.every((f) => acted.has(f.id))) acted.clear();
  }

  function rotate() {
    const s = get();
    const queue = syncQueue(s.fighters, [...s.queue]);
    const first = queue.shift();
    if (first) queue.push(first);
    markActed(first, s.fighters);
    set({ queue, chain: 0 });
  }

  function successChain() {
    qteWindow = null;
    clearTimers();
    const s = get();
    const chain = Math.min(5, s.chain + 1);
    const queue = syncQueue(s.fighters, [...s.queue]);
    const cur = queue.shift();
    if (cur) queue.push(cur);
    markActed(cur, s.fighters);
    const allyIndex = queue.findIndex((id) => id !== cur && !acted.has(id) && s.fighters.find((f) => f.id === id && f.side === "party" && f.vigor > 0));
    if (allyIndex > 0) {
      const [id] = queue.splice(allyIndex, 1);
      queue.unshift(id);
    }
    set({ queue, chain, phase: "choose" });
    pushLog(`Chain ${chain}. Damage up.`);
    playSfx("Quest Accept Chime", "ui");
    beginTurn();
  }

  function failChain() {
    qteWindow = null;
    clearTimers();
    if (get().phase !== "qte") return;
    pushLog("The chain breaks.");
    playSfx("Trap Snap", "miss");
    rotate();
    beginTurn();
  }

  function cue(kind: string, clip: string, ms = 800, targetId?: string, fs?: Fighter[]) {
  const pt = targetId ? arenaPoint(fs ?? useGame.getState().fighters, targetId) : undefined;
  playAct(kind, clip, ms, pt);
}

function hitEnemy(attacker: Fighter, target: Fighter, mult: number, fs: Fighter[], sound?: { rate?: number; attack?: string; keepGauge?: boolean }) {
    const bonus = 1 + get().chain * 0.05;
    let used = mult * bonus;
    let executed = false;
    if (attacker.kind === "pusher" && attacker.gauge >= 100 && mult > 0 && !sound?.keepGauge) {
      attacker.gauge = 0;
      if (!target.boss && !target.mini) {
        target.vigor = 0;
        executed = true;
        pushLog(`${attacker.name}'s gauge ends ${target.name}.`);
        float("END", "hurt", target.id);
        playSfx("Katana Unsheathe", "slash");
        playSfx("Critical Hit Ding");
        foeDown(target);
        return;
      }
      used *= 2.15;
      playSfx("Critical Hit Ding");
      pushLog("The gauge crashes against a boss.");
    }
    const shield = { pool: get().shield };
    const guardian = fs.find((f) => f.kind === "trippy" && f.vigor > 0) ?? null;
    const result = strike(attacker, target, used, shield, guardian);
    set({ shield: shield.pool });
    pushLog(result.text);
    if (result.amount > 0) {
      float(`${result.crit ? "!" : ""}${executed ? "END" : `-${result.amount}`}`, "hurt", target.id);
      if (sound?.attack) playSfx(sound.attack, "shot");
      else if (attacker.kind === "warden") playSfx(result.crit ? "Warden Shotgun Blast" : "Warden Pistol Shot", "shot");
      else if (attacker.kind === "pusher") playSfx("Katana Slash", "slash", 0.66, sound?.rate ?? 1);
      else if (attacker.kind === "trippy") playSfx(result.crit ? "Thunder Hammer Slam" : "Jump Land Thud", "thud");
      else playSfx(FOE_ATTACK[attacker.kind] ?? "Shield Bash Impact", "slash");
      if (target.side === "party") {
        playSfx("Enemy Stagger Groan", "hurt");
        if (target.vigor <= 0) playSfx(PARTY_DOWN, "hurt");
      }
      if (target.vigor <= 0) foeDown(target);
      if (target.side === "party") cue(target.kind, target.vigor <= 0 ? "Down" : "Hit", target.vigor <= 0 ? 1600 : 620);
    } else playSfx("Arrow Whizz", "miss");
    if (attacker.kind === "pusher" && attacker.level >= 50) {
      attacker.gauge = Math.min(100, attacker.gauge + 8);
    }
  }

  function runEnemy() {
    const s = get();
    if (s.phase !== "enemy") return;
    const fs = s.fighters.map((f) => ({ ...f, buffs: f.buffs.map((b) => ({ ...b })) }));
    const me = fs.find((f) => f.id === s.queue[0]);
    if (!me || me.side !== "enemy") {
      set({ fighters: fs });
      beginTurn();
      return;
    }
    const party = living(fs, "party").sort((a, b) => a.vigor / a.vigorMax - b.vigor / b.vigorMax);
    let target = party[0];
    if (me.confuse > 0 && Math.random() < 0.3) {
      const mates = living(fs, "enemy");
      target = mates[Math.floor(Math.random() * mates.length)] ?? target;
    }
    if (target) hitEnemy(me, target, get().escalated && me.boss ? 1.15 : 1, fs);
    if (me.boss && get().escalated && target && target.vigor > 0 && me.vigor > 0) {
      const again = living(fs, "party").sort((a, b) => a.vigor - b.vigor)[0];
      if (again) hitEnemy(me, again, 0.75, fs);
    }
    tickBuffs(me);
    set({ fighters: fs });
    if (checkEnd()) return;
    rotate();
    beginTurn();
  }

  function releaseWrath() {
    const s = get();
    const fs = s.fighters.map((f) => ({ ...f, buffs: f.buffs.map((b) => ({ ...b })) }));
    const me = fs.find((f) => f.kind === "warden");
    const target = fs.find((f) => f.id === s.targetId && f.vigor > 0 && f.side === "enemy") ?? living(fs, "enemy")[0];
    if (me && target) {
      me.channel = false;
      cue("warden", "Shoot", 700);
      hitEnemy(me, target, 2.5, fs, { attack: "Lightning Bolt Zap" });
      if (target.vigor > 0) target.stun = Math.max(target.stun, 2);
      pushLog("Warden's Wrath lands.");
    }
    set({ fighters: fs });
    if (!checkEnd()) afterPlayer(me?.id ?? "warden");
  }

  function ensurePlayer(kind?: string): Fighter | null {
    const s = get();
    if (s.phase !== "choose") return null;
    const me = current(s);
    if (!me || me.side !== "party") return null;
    if (kind && me.kind !== kind) return null;
    return me;
  }

  /** `mut` may return ms to hold the turn (an attack string still playing)
   *  before the chain QTE / next turn; the menu stays closed meanwhile. */
  function commit(mut: (fs: Fighter[], me: Fighter) => void | number, chainable = true) {
    const s = get();
    // Round 21: battle commits are gameplay input — held while the
    // graphics context is lost (banner says the watch is paused).
    if (s.contextLost) return;
    const me0 = current(s);
    if (!me0 || s.phase !== "choose" || me0.side !== "party") return;
    const fs = s.fighters.map((f) => ({ ...f, buffs: f.buffs.map((b) => ({ ...b })) }));
    const me = fs.find((f) => f.id === me0.id)!;
    const hold = mut(fs, me);
    tickBuffs(me);
    me.div = Math.min(me.divMax, me.div);
    set({ fighters: fs, spellOpen: false });
    if (checkEnd()) return;
    const next = () => {
      holdDone = null;
      if (chainable) afterPlayer(me.id);
      else {
        rotate();
        beginTurn();
      }
    };
    if (hold && hold > 0) {
      holdDone = next;
      set({ phase: "enemy" });
      // sim clock, like the string itself; checkEnd() is where a kill made
      // during the string finally ends the fight (she is home by then)
      simAfter(hold, () => {
        if (get().phase === "enemy" && !checkEnd()) next();
      });
      return;
    }
    next();
  }

  /** Pusher's Attack: run in to sword reach, Slash1-5 back to back in place
   *  (each hit lands at its blade contact), then turn and run back to her slot.
   *  The string always plays out on the first foe's spot: a kill only makes the
   *  later cuts find nothing. Nothing here ends the fight or opens the chain
   *  QTE; commit()'s hold does that once she is home. Steps run on the sim clock. */
  function pusherCombo(meId: string, firstId: string, fs: Fighter[]): number {
    const spot = arenaPoint(fs, firstId);
    const run = comboRun(arenaPoint(fs, "pusher"), spot);
    if (run.ms) playAct("pusher", "Run", run.ms, spot, "in");
    PUSHER_COMBO.forEach((h, i) => {
      const at = run.ms + PUSHER_COMBO_AT[i];
      // hold the last frame a beat so the next cut always takes over from it
      simAfter(at, () => {
        if (get().phase === "enemy") playAct("pusher", h.clip, h.dur + 150, spot);
      });
      simAfter(at + h.contact, () => {
        const s = get();
        if (s.phase !== "enemy") return;
        const list = s.fighters.map((f) => ({ ...f, buffs: f.buffs.map((b) => ({ ...b })) }));
        const me = list.find((f) => f.id === meId);
        const target = list.find((f) => f.id === firstId);
        if (!me || me.vigor <= 0 || !target || target.vigor <= 0) return; // already down: the cut finds nothing
        hitEnemy(me, target, h.mult, list, { rate: PUSHER_SLASH_RATE[i] ?? 1 });
        set({ fighters: list });
        // the contact FX (flash, ring, sparks, hit-stop) are driven by this same event
        if (spot) emitComboContact(i, spot);
      });
    });
    const back = run.ms + PUSHER_COMBO_MS;
    // turn (COMBO_TURN_MS, pivoting in place), run back to her slot, turn to face the foes again
    if (run.ms) simAfter(back, () => get().phase === "enemy" && playAct("pusher", "Run", run.ms + 2 * COMBO_TURN_MS, spot, "out"));
    return back + (run.ms ? run.ms + 2 * COMBO_TURN_MS : 0) + 150;
  }

  function buff(f: Fighter, id: string, turns: number, part: Partial<Fighter["buffs"][number]>) {
    f.buffs = f.buffs.filter((b) => b.id !== id);
    f.buffs.push({ id, turns, atk: 0, def: 0, agi: 0, pre: 0, ...part });
  }

  function randomEnemies(fs: Fighter[]) {
    return living(fs, "enemy");
  }

  kickoffTurn = () => beginTurn();

  // Round 22: shared resume for a held enemy-phase turn (manual
  // Halt and auto-pause/context restore both land here). First
  // idea was beginTurn() for any party head; that re-ticked
  // poison/burn/aura/shield for a channeling Warden whose wrath
  // timer was merely cleared by the pause. Better: re-arm the
  // wrath release directly. Third pass: only a pause-potion
  // revive (party head, not channeling) earns a fresh beginTurn.
  function resumeHeldTurn() {
    if (holdDone) return; // combo resumes on the sim clock
    const me = current();
    if (me?.side === "party" && me.channel) {
      laterAfterFrames(() => {
        if (get().phase === "enemy") releaseWrath();
      }, 400);
    } else if (me?.side === "party") beginTurn();
    else laterAfterFrames(() => get().phase === "enemy" && runEnemy(), 400);
  }

  return {
    phase: "title",
    pausedFrom: "explore",
    region: "forest",
    dose: "trial",
    durationMs: TRIAL_MS,
    remainingMs: TRIAL_MS,
    party: freshParty(EMPTY_FLAGS),
    items: { potion: 4, antidote: 1 },
    flags: { ...EMPTY_FLAGS },
    defeated: [],
    marks: [],
    contrast: false,
    musicMuted: isMusicMuted(),
    sfxMuted: isSfxMuted(),
    audioNotice: null,
    dismissAudioNotice: () => set({ audioNotice: null }),
    dismissAssetsError: () => set({ assetsError: null }),
    saveNotices: [],
    autoPaused: false,
    contextLost: false,
    restoreStalled: false,
    setContextLost: (lost, stalled = false) => {
      // Round 21: a regroup hold started before the loss must not
      // fire blind on its wall-clock timer while graphics are gone.
      if (lost) regroupHold.cancel();
      set({ contextLost: lost, restoreStalled: lost && stalled });
    },
    setTabHidden: (hidden) => {
      const s = get();
      if (hidden) {
        // Pause exactly like the menu (timers cleared, QTE window restarts
        // on resume) so nothing fires unseen and the watch cannot jump.
        // A save screen or talk already holds the watch; leave those alone.
        if (s.saveMenu) return;
        if (
          s.phase === "explore" || s.phase === "choose" || s.phase === "enemy" ||
          s.phase === "qte" || s.phase === "fieldqte"
        ) {
          pauseQteWindow();
          clearWallTimers();
          regroupHold.cancel();
          set({ phase: "pause", pausedFrom: s.phase, autoPaused: true });
        }
        return;
      }
      // Resume only the pause the hide caused; a manual Halt stays halted.
      // Round 19: never resume behind the Save/Load screen or while
      // the graphics context is still lost (context restore and
      // visibilitychange both land here).
      if (!s.autoPaused || s.saveMenu || s.contextLost) return;
      set({ autoPaused: false });
      if (s.phase === "pause") {
        const back = s.pausedFrom;
        set({ phase: back });
        // A held combo (holdDone) resumes on the sim clock by itself;
        // only a plain enemy turn needs its wall timer re-armed.
        if (back === "enemy") resumeHeldTurn(); // round 22: wrath re-arm, revive beginTurn
        // qte: the remounted prompt calls qteShown(), which spends only
        // the time that was left when the tab hid
      }
    },
    assetsGate: freshAssetGate(),
    assetsReady: false,
    assetsError: null,
    assetsRetry: 0,
    reportCriticalLoaded: (id, generation) => {
      const gate = reportAssetLoaded(get().assetsGate, id, generation);
      if (gate !== get().assetsGate) {
        const open = assetGateOpen(gate);
        // A download that lands late (after the stall timeout reported
        // it failed) re-opens the gate; the failure banner must not
        // keep claiming models failed.
        set({ assetsGate: gate, assetsReady: open, ...(open ? { assetsError: null } : {}) });
      }
    },
    reportCriticalFailed: (id, generation) => {
      const gate = reportAssetFailed(get().assetsGate, id, generation);
      // A failure never ungates Start/timer by itself: the gate opens only
      // when everything loads, or the player explicitly picks stand-ins.
      if (gate !== get().assetsGate) set({ assetsGate: gate, assetsReady: assetGateOpen(gate) });
    },
    playWithStandIns: () => {
      const gate = chooseDegraded(get().assetsGate);
      if (gate === get().assetsGate) return;
      click();
      set({ assetsGate: gate, assetsReady: assetGateOpen(gate) });
    },
    setAssetsError: (msg) => {
      // Round 15: failures used to overwrite each other — the banner
      // named only the last model, and dismissing it hid the rest.
      // Accumulate distinct "(label)" parts (capped); null clears all.
      const cur = get().assetsError;
      if (msg === null) {
        if (cur !== null) set({ assetsError: null });
        return;
      }
      if (!cur) { set({ assetsError: msg }); return; }
      if (cur.includes(msg)) return;
      const parts = cur.match(/\([^)]*\)/g) ?? [cur];
      if (parts.length >= 4) return;
      set({ assetsError: [...parts, msg].join(" ") });
    },
    retryAssets: () => {
      click();
      // Retry re-gates immediately: Start disables and the watch pauses
      // until the new generation loads (or stand-ins are chosen again).
      const gate = retryAssetGate(get().assetsGate);
      set({ assetsGate: gate, assetsReady: false, assetsRetry: gate.generation, assetsError: null });
    },
    decoderFallback: false,
    setDecoderFallback: (on) => {
      if (get().decoderFallback !== on) set({ decoderFallback: on });
    },
    qteExtended: (() => {
      try {
        return typeof window !== "undefined" && window.localStorage?.getItem(QTE_EXTENDED_KEY) === "1";
      } catch {
        return false; // storage denied (private mode): default off, never crash boot
      }
    })(),
    toggleQteExtended: () => {
      click();
      const next = !get().qteExtended;
      try {
        window.localStorage?.setItem(QTE_EXTENDED_KEY, next ? "1" : "0");
      } catch {
        /* storage unavailable; the toggle still applies this session */
      }
      set({ qteExtended: next });
    },
    talk: [],
    talkIndex: 0,
    afterTalk: null,
    toast: null,
    toastSeq: 0,
    fighters: [],
    queue: [],
    encounterId: null,
    targetId: null,
    spellOpen: false,
    chain: 0,
    log: [],
    floats: [],
    qteDigit: 1,
    qteSeq: 0,
    victory: null,
    dismissVictory: () => {
      // Round 23: manual dismiss was the one victory path not held
      // blind (auto-dismiss already was) — Enter/click behind the
      // banner threw the summary away unseen.
      // Round 26: + hidden/Save-Load — Enter behind either threw the
      // summary away unseen (focus effect now also holds hidden).
      if (get().contextLost || get().saveMenu || (typeof document !== "undefined" && document.hidden)) return;
      click();
      set({ victory: null });
    },
    qteShown: (seq) => {
      const s = get();
      if (seq !== qteSeq || (s.phase !== "qte" && s.phase !== "fieldqte")) return;
      // Round 22: a prompt mounting while graphics are lost must
      // not start its window blind; ui re-fires qteShown on restore.
      if (s.contextLost || s.saveMenu || (typeof document !== "undefined" && document.hidden)) return; // round 25: hidden prompt must not start its window unseen
      // One window per prompt: a remount/re-render of the same prompt
      // must not reset it, and a resume after pause spends only the
      // remainder captured by pauseQteWindow().
      if (qteWindow?.seq === seq && qteWindow.remaining === null) return;
      clearWallTimers();
      const resumed = qteWindow?.seq === seq ? qteWindow : null;
      const windowMs = resumed ? (resumed.remaining ?? 0) : qteWindowMs(s.qteExtended);
      // the window is QTE_MS of wall clock AND at least QTE_FRAMES painted
      // frames, so at 1-2 FPS the prompt still stays up for several seconds
      const framesElapsed = resumed ? resumed.framesElapsed : 0;
      qteWindow = {
        seq,
        deadline: Date.now() + windowMs,
        remaining: null,
        frames0: sim.frames - framesElapsed,
        framesElapsed,
      };
      const expire = () => {
        const now = get();
        if (seq !== qteSeq || qteWindow?.seq !== seq) return;
        // Round 22: expiry held while lost/behind save — the
        // answer buttons are disabled then, so failing here was
        // resolving unseen (pause normally clears this timer).
        if (now.contextLost || now.saveMenu || now.phase === "pause" || (typeof document !== "undefined" && document.hidden)) { // round 25: + hidden
          qteWindow.deadline = Date.now() + 400;
          later(expire, 400);
          return;
        }
        if (sim.frames - qteWindow.frames0 < QTE_FRAMES) {
          qteWindow.deadline = Date.now() + 150;
          later(expire, 150);
          return;
        }
        qteWindow = null;
        if (now.phase === "qte") failChain();
        else if (now.phase === "fieldqte") failField(now.field?.id ?? "");
      };
      later(expire, windowMs);
    },
    field: null,
    shield: 0,
    shieldTurns: 0,
    lordTurns: 0,
    summoned: false,
    escalated: false,
    failReason: "wipe",
    joke: JOKES.forest,
    crackSeen: 0,
    hasSave: false,
    saveMenu: null,
    saveSel: 0,
    saveConfirm: null,
    saves: { auto: null, slots: [null, null, null] },
    ringFocus: 0,
    spellFocus: 0,
    regroupHold: null,

    boot: () => {
      migrateLegacy();
      set({ hasSave: hasAnySave(), saves: listSaves(), saveNotices: saveNotices() });
      // Cross-tab: another tab saving/loading must refresh this tab's
      // rows instead of showing (and overwriting from) a stale list.
      if (typeof window !== "undefined" && typeof window.addEventListener === "function" && !(window as unknown as { __riStorageBound?: boolean }).__riStorageBound) {
        (window as unknown as { __riStorageBound?: boolean }).__riStorageBound = true;
        window.addEventListener("storage", (e) => {
          if (e.key && !e.key.startsWith(LEGACY_KEY)) return;
          set({ hasSave: hasAnySave(), saves: listSaves(), saveNotices: saveNotices() });
        });
      }
    },

    openSaveLoad: (from) => {
      regroupHold.cancel();
      const saves = listSaves();
      set({ saveMenu: from, saveConfirm: null, saves, hasSave: hasAnySave(), saveNotices: saveNotices() });
    },
    closeSaveLoad: () => set({ saveMenu: null, saveConfirm: null }),
    selectSlot: (slot) => {
      if (isSlot(slot)) set({ saveSel: slot });
    },
    requestSave: (slot) => {
      const s = get();
      if (s.saveMenu !== "halted" || !isSlot(slot)) return;
      if (s.saves.slots[slot]) set({ saveSel: slot, saveConfirm: slot });
      else get().manualSave(slot);
    },
    confirmOverwrite: () => {
      const slot = get().saveConfirm;
      if (slot === null) return;
      get().manualSave(slot);
    },
    cancelSaveConfirm: () => set({ saveConfirm: null }),
    loadFrom: (where) => {
      if (!get().assetsReady || get().contextLost) return; // same gate as Start: no loading into a half-loaded/black world
      const { save, issues, present } = readAtDetailed(where);
      if (!save) {
        if (present) set({ saveNotices: saveNotices() });
        return;
      }
      regroupHold.cancel();
      clearTimers();
      // a combo hold left over from a paused fight must not resume into the loaded game (v3.1)
      holdDone = null;
      qteWindow = null;
      applySave(save);
      set({
        saveMenu: null,
        saveConfirm: null,
        saveNotices: saveNotices(),
        ...(issues.length
          ? { toast: `Save repaired: ${issues.join("; ")}.` }
          : {}),
      });
    },
    setRingFocus: (i) => {
      if (get().contextLost) return; // round 21: ring focus held blind
      const n = ((Math.round(i) % RING.length) + RING.length) % RING.length;
      if (RING[n] !== "regroup") regroupHold.end("pad");
      set({ ringFocus: n });
    },
    cycleTarget: (dir) => {
      const s = get();
      if (s.contextLost) return;
      const foes = s.fighters.filter((f) => f.side === "enemy" && f.vigor > 0);
      if (!foes.length) return;
      const i = foes.findIndex((f) => f.id === s.targetId);
      const next = foes[(i + dir + foes.length) % foes.length] ?? foes[0];
      set({ targetId: next.id });
    },
    holdRegroupStart: (src) => {
      const s = get();
      if (s.phase !== "choose" || s.spellOpen || s.saveMenu || s.contextLost) return;
      regroupHold.start(src);
    },
    holdRegroupEnd: (src) => regroupHold.end(src),

    start: (dose) => {
      // No loading gate meant Start could begin (and the watch tick) while
      // the party GLBs were still streaming in.
      if (!get().assetsReady || get().contextLost) return; // round 21: no run entry while graphics lost
      click();
      clearTimers();
      holdDone = null;
      qteWindow = null;
      acted.clear();
      regroupHold.cancel();
      const flags = { ...EMPTY_FLAGS };
      const durationMs = dose === "full" ? FULL_MS : TRIAL_MS;
      const party = freshParty(flags);
      preciseRemaining = durationMs;
      resetSim(0, 11, 0);
      // Full reset: Title -> Start after a Lord fight used to leak the
      // shield pool, lordTurns/summoned/escalated, the victory card, a
      // field QTE and the success/game-over end state into the new run.
      set({
        phase: "explore",
        pausedFrom: "explore",
        autoPaused: false,
        region: "forest",
        dose,
        durationMs,
        remainingMs: durationMs,
        party,
        items: { potion: 4, antidote: 1 },
        flags,
        defeated: [],
        marks: [],
        talk: [],
        talkIndex: 0,
        afterTalk: null,
        toast: null,
        fighters: [],
        queue: [],
        chain: 0,
        log: [],
        floats: [],
        crackSeen: 0,
        spellOpen: false,
        encounterId: null,
        targetId: null,
        victory: null,
        field: null,
        shield: 0,
        shieldTurns: 0,
        lordTurns: 0,
        summoned: false,
        escalated: false,
        failReason: "wipe",
        joke: JOKES.forest,
        saveMenu: null,
        saveConfirm: null,
        ringFocus: 0,
        spellFocus: 0,
      });
      checkpoint(true);
      const intro = () => {
        // Round 21: context loss inside the window defers the intro
        // instead of opening talk blind (or eating it entirely).
        if (get().flags.intro || get().region !== "forest") return;
        if (get().phase === "title" || get().phase === "gameover" || get().phase === "success") return;
        // Round 24: pause/save/battle in the window ate the intro
        // (and pause cancelled its later() timer). Defer like
        // region talk; uiLater survives clearWallTimers.
        if (get().contextLost || get().saveMenu || get().phase !== "explore") { uiLater(intro, 800); return; }
        if (get().phase === "explore" && get().region === "forest" && !get().flags.intro && !get().saveMenu) {
          set({ flags: { ...get().flags, intro: true } });
          say(TALKS.forest);
        }
      };
      uiLater(intro, 1600);
    },

    // Title -> Continue opens the save/load screen (load path) instead of loading at once.
    continueSave: () => {
      click();
      get().openSaveLoad("title");
    },

    advanceTalk: () => {
      const s = get();
      if (s.phase !== "talk" || s.contextLost) return; // round 21: dialogue held blind
      click();
      if (s.talkIndex < s.talk.length - 1) {
        set({ talkIndex: s.talkIndex + 1 });
        return;
      }
      const after = s.afterTalk;
      set({ phase: after === "success" ? "success" : "explore", talk: [], afterTalk: null });
    },

    interact: () => {
      const s = get();
      if (s.phase !== "explore" || s.contextLost) return;
      for (const enc of ENCOUNTERS[s.region]) if (GUARDS.has(enc.id) && tryGuardEncounter(enc.id, 4.5)) return;
      const spot = nearestSpot(s);
      if (!spot) {
        note("Nothing here.");
        return;
      }
      const flags = { ...s.flags };
      const items = { ...s.items };
      const marks = new Set(s.marks);
      if (spot.id === "fungus") {
        if (flags.fungi) return note("The fungi have already spoken.");
        flags.fungi = true;
        set({ flags });
        refillMaxes(flags);
        playSfx("Spore Cloud Hiss");
        note(s.flags.grannyGift ? "Fungi dust. Divination swells. A line of lore sticks: the dose was never meant to leave the castle." : "Fungi dust. Divination swells. Esmeralda, just east of where you started, would take a handful.");
        return;
      }
      if (spot.id === "walter") {
        playSfx("Quest Accept Chime", "ui");
        say([
          { speaker: "Walter", text: "The cough sits in the ribs now. Selena's watch is still running. That is the time you have." },
          { speaker: "Warden", text: "Stay here, Dad. The dose is in the castle. We'll bring it back." },
          { speaker: "Walter", text: "Then go. Don't spend the watch standing with me." },
        ]);
        return;
      }
      if (spot.id === "esmeralda") {
        const mend = (fracV: number, fracD: number) => {
          const party = { ...get().party };
          for (const id of HERO_ORDER) {
            const max = heroStats(id, party[id].level, flags);
            if (party[id].vigor <= 0) continue; // cookies don't revive the dead
            party[id] = {
              ...party[id],
              vigor: Math.min(max.vigorMax, party[id].vigor + Math.round(max.vigorMax * fracV)),
              div: Math.min(max.divMax, party[id].div + Math.round(max.divMax * fracD)),
            };
          }
          return party;
        };
        if (flags.grannyGift) {
          say([{ speaker: "Esmeralda", text: "The basket is lighter now. Go north. I'll keep this corner." }]);
          return;
        }
        if (flags.fungi) {
          flags.grannyGift = true;
          flags.grannyCookie = true;
          marks.add("Esmeralda's sweets");
          items.potion = Math.min(ITEM_CAP, items.potion + 1);
          set({ flags, items, marks: [...marks], party: mend(0.45, 0.2) });
          playSfx("Healing Potion Drink", "ui");
          say([
            { speaker: "Esmeralda", text: "Blue fungi. Good. Cookies for all three of you, and the other sweets. Lemon, anise, a little ginger." },
            { speaker: "Warden", text: "Grandmother. Stay in this corner. We'll bring the dose back." },
            { speaker: "Esmeralda", text: "Then don't dawdle. That watch was Selena's, and it still runs." },
          ]);
          return;
        }
        if (!flags.grannyCookie) {
          flags.grannyCookie = true;
          set({ flags, party: mend(0.12, 0) });
          playSfx("Gold Coins Spill", "ui");
          say([
            { speaker: "Esmeralda", text: "Warden. You still wear her watch. I am Esmeralda. I baked before the mist came in." },
            { speaker: "Warden", text: "Grandmother. You shouldn't be this far into the wood." },
            { speaker: "Esmeralda", text: "The blue fungi by the path. Bring me a handful. There's a cookie now, and other sweets when you come back." },
          ]);
          return;
        }
        say([{ speaker: "Esmeralda", text: "The blue fungi. Just a handful. The rest of the basket waits on the stump." }]);
        return;
      }
      if (spot.id === "chest-f") {
        if (s.defeated.includes("chest-f")) return note("Empty.");
        items.potion = Math.min(ITEM_CAP, items.potion + 1);
        set({ items, defeated: [...s.defeated, "chest-f"] });
        note("A moss chest. One potion.");
        playSfx("Chest Open", "ui");
        return;
      }
      if (spot.id === "vine") {
        if (flags.vines) return note("The vines are already cut.");
        flags.vines = true;
        set({ flags });
        playSfx("Katana Slash", "slash");
        say([
          { speaker: "Pusher S", text: "Vines. Your ant can wait. I'll cut." },
          { speaker: "Warden", text: "I'll keep time while you cut. Trippy just stands in the cut." },
        ]);
        return;
      }
      if (spot.id === "fish") {
        playSfx("Water Splash");
        openField("fish", 3);
        return;
      }
      if (spot.id === "shrine") {
        playSfx("Shrine Bells Chime");
        say([
          { speaker: "Shrine", text: "Esmeralda's stone names the Apothecary Lord. It does not say why he locked the dose away." },
          { speaker: "Warden", text: "Then the castle will." },
        ]);
        return;
      }
      if (spot.id === "cave") {
        if (flags.amulet) return note("The cave is picked clean.");
        flags.amulet = true;
        set({ flags });
        refillMaxes(flags);
        playSfx("Secret Door Reveal");
        note("An amulet. Vigor runs deeper.");
        return;
      }
      if (spot.id === "bark") {
        if (s.defeated.includes("bark")) return note("The willow is stripped.");
        items.antidote = Math.min(ITEM_CAP, items.antidote + 1);
        set({ items, defeated: [...s.defeated, "bark"] });
        playSfx("Mana Potion Sip");
        note("Bark strips. An antidote.");
        return;
      }
      if (spot.id === "burn") {
        if (flags.burned) return note("Ash and a path.");
        flags.burned = true;
        set({ flags });
        playSfx("Warden Pistol Shot", "shot");
        note("Warden burns the grass. A hilt glints underneath.");
        return;
      }
      if (spot.id === "hilt") {
        if (!flags.burned) return note("The grass is too thick.");
        if (flags.hilt) return note("The hilt is already on Pusher's belt.");
        flags.hilt = true;
        set({ flags });
        playSfx("Katana Unsheathe");
        note("Sword hilt. Attacks bite harder.");
        return;
      }
      if (spot.id === "pillars") {
        if (flags.wisdom) return note("The pillars are quiet.");
        playSfx("Magic Cast Chime");
        openField("pillars", 3);
        return;
      }
      if (spot.id === "spikes") {
        if (s.defeated.includes("spikes")) return note("The spikes are spent.");
        playSfx("Trap Snap");
        openField("spikes", 1);
        return;
      }
      if (spot.id === "vial") {
        if (s.defeated.includes("vial")) return note("Glass and nothing else.");
        const party = { ...s.party };
        const hurt = Math.random() < 0.5;
        const livingIds = HERO_ORDER.filter((hid) => party[hid].vigor > 0);
        const id = (livingIds.length ? livingIds : HERO_ORDER).slice().sort((a, b) => party[a].vigor / heroStats(a, party[a].level, flags).vigorMax - party[b].vigor / heroStats(b, party[b].level, flags).vigorMax)[0];
        const max = heroStats(id, party[id].level, flags).vigorMax;
        if (hurt) party[id] = { ...party[id], vigor: Math.max(1, party[id].vigor - 30) };
        else party[id] = { ...party[id], vigor: Math.min(max, party[id].vigor + 50) };
        set({ party, defeated: [...s.defeated, "vial"] });
        playSfx(hurt ? "Enemy Stagger Groan" : "Healing Potion Drink", hurt ? "hurt" : "heal");
        note(hurt ? "The vial bites. Someone loses vigor." : "The vial is kind. Vigor returns.");
        return;
      }
      if (spot.id === "armor") {
        if (flags.armor) return note("The stand is empty.");
        flags.armor = true;
        set({ flags });
        refillMaxes(flags);
        playSfx("Gold Coins Spill");
        note("Secret armor. The party can take more.");
        return;
      }
      if (spot.id === "lab") {
        if (flags.lab) return note("You already know why he locked the cure.");
        flags.lab = true;
        set({ flags });
        playSfx("Secret Door Reveal");
        say(LAB_TALK);
        return;
      }
      if (spot.kind === "fishing" || spot.kind === "pillar" || spot.kind === "spikes") return;
      void marks;
    },

    fire: () => {
      const s = get();
      if (s.phase !== "explore" || s.contextLost) return;
      const spot = nearestSpot(s);
      // GDD: Warden's gun burns grass to reveal paths. Always show the shot
      // (it used to be a sound + a toast only).
      const ahead: [number, number, number] = [sim.x - Math.sin(sim.yaw) * 6, 1.1, sim.z - Math.cos(sim.yaw) * 6];
      playAct("warden", "Shoot", 650, spot?.id === "burn" ? [spot.x, 0.6, spot.z] : ahead);
      if (spot?.id === "burn") get().interact();
      else {
        playSfx("Warden Pistol Shot", "shot");
        note(s.region === "grass" && !s.flags.burned ? "Nothing here burns. Find the dry grass." : "Warden fires a warning shot. Nothing here burns.");
      }
    },

    togglePause: () => {
      const s = get();
      // Round 19: Resume (button, backdrop click, Esc) must not
      // unpause the watch while graphics are lost.
      if (s.phase === "pause" && s.contextLost) return;
      if (s.phase === "pause") {
        click();
        const back = s.pausedFrom;
        set({ phase: back, autoPaused: false });
        // A held combo (holdDone) resumes on the sim clock by itself —
        // calling it here used to finish the turn and cancel the
        // remaining cuts. Only a plain enemy turn re-arms its timer.
        if (back === "enemy") resumeHeldTurn(); // round 22
        // qte: the remounted prompt calls qteShown(), which spends only
        // the time that was left when the menu opened
        return;
      }
      if (s.phase === "explore" || s.phase === "choose" || s.phase === "enemy" || s.phase === "qte" || s.phase === "fieldqte") {
        click();
        pauseQteWindow();
        clearWallTimers();
        regroupHold.cancel();
        set({ phase: "pause", pausedFrom: s.phase, autoPaused: false });
      }
    },

    toggleContrast: () => {
      click();
      set((s) => ({ contrast: !s.contrast }));
    },
    toggleMusicMute: () => {
      const next = !get().musicMuted;
      click();
      setMusicMuted(next);
      set({ musicMuted: next });
    },
    toggleSfxMute: () => {
      const next = !get().sfxMuted;
      if (next) click();
      setSfxMuted(next);
      set({ sfxMuted: next });
      if (!next) click();
    },

    // Manual Save writes only the chosen manual slot (1-3). It cannot write the autosave row.
    manualSave: (slot) => {
      if (!isSlot(slot)) return;
      writeSlot(slot, snapshot(true));
      set({ hasSave: true, saves: listSaves(), saveSel: slot, saveConfirm: null, saveNotices: saveNotices() });
      playSfx("Save Point Glow", "ui");
      note("Saved under the watch.");
    },

    toTitle: () => {
      click();
      clearTimers();
      holdDone = null;
      qteWindow = null;
      regroupHold.cancel();
      acted.clear();
      set({
        phase: "title",
        pausedFrom: "explore",
        autoPaused: false,
        fighters: [],
        queue: [],
        encounterId: null,
        targetId: null,
        spellOpen: false,
        chain: 0,
        talk: [],
        talkIndex: 0,
        afterTalk: null,
        victory: null,
        field: null,
        shield: 0,
        shieldTurns: 0,
        lordTurns: 0,
        summoned: false,
        escalated: false,
        floats: [],
        saveMenu: null,
        saveConfirm: null,
      });
    },

    // Retry: the most recently written of the autosave and the 3 manual slots (by write
    // time); with no save at all, start(dose) as before.
    retry: () => {
      if (!get().assetsReady || get().contextLost) return; // round 21 entry gate
      click();
      const found = newestSave();
      clearTimers();
      holdDone = null;
      qteWindow = null;
      regroupHold.cancel();
      if (!found) {
        get().start(get().dose);
        return;
      }
      const save: Save = { ...found.save };
      const marks = new Set(save.marks);
      marks.add("Dose lost");
      save.marks = [...marks];
      // The Retry write-back is a system write: it goes to the autosave row, never into a
      // player's manual slot (GM review Dec 12, call 2).
      writeAuto(save);
      applySave(save);
      set({ saves: listSaves() });
    },

    abuse: () => {
      commit((fs, me) => {
        const foes = randomEnemies(fs);
        const target = fs.find((f) => f.id === get().targetId && f.vigor > 0 && f.side === "enemy") ?? foes[0];
        if (!target) return;
        if (me.kind === "pusher") {
          me.gauge = Math.min(100, me.gauge + 25);
          me.div = Math.min(me.divMax, me.div + Math.round(me.divMax * 0.08));
          if (me.level >= 50) me.gauge = Math.min(100, me.gauge + 1);
          return pusherCombo(me.id, target.id, fs);
        }
        cue(me.kind, me.kind === "warden" ? "Shoot" : me.kind === "trippy" ? "Punch" : "Slash", me.kind === "warden" ? 700 : me.kind === "trippy" ? 720 : 780, target.id, fs);
        hitEnemy(me, target, 1, fs);
        me.div = Math.min(me.divMax, me.div + Math.round(me.divMax * 0.08));
      });
    },

    openSpells: () => {
      if (get().phase !== "choose" || get().contextLost) return;
      click();
      set({ spellOpen: true, spellFocus: 0 });
    },
    moveSpellFocus: (dir) => {
      const s = get();
      if (s.phase !== "choose" || !s.spellOpen || s.saveMenu || s.contextLost) return;
      const n = spellList(s).length;
      if (!n) return;
      set({ spellFocus: (((s.spellFocus + dir) % n) + n) % n });
    },
    castFocusedSpell: () => {
      const s = get();
      if (s.phase !== "choose" || !s.spellOpen || s.saveMenu || s.contextLost) return;
      const skill = spellList(s)[s.spellFocus];
      if (skill) s.cast(skill.id);
    },
    closeSpells: () => {
      click();
      set({ spellOpen: false });
    },

    cast: (skillId) => {
      const skill = SKILLS.find((k) => k.id === skillId);
      const me0 = ensurePlayer();
      if (!skill || !me0 || skill.passive || skill.hero !== me0.kind) return;
      const cost = spellCost(me0.kind as HeroId, me0.level, skill.cost);
      if (me0.div < cost) {
        note("Not enough divination.");
        return;
      }
      commit((fs, me) => {
        me.div -= spellCost(me.kind as HeroId, me.level, skill.cost);
        const foes = () => randomEnemies(fs);
        const one = () => fs.find((f) => f.id === get().targetId && f.side === "enemy" && f.vigor > 0) ?? foes()[0];
        const tgt = one()?.id;
        spellCue(skill.id);
        if (me.kind === "warden") cue(me.kind, skill.id === "wrath" ? "Aim" : skill.id === "reload" ? "Reload" : "Shoot", skill.id === "wrath" ? 1400 : 800, tgt, fs);
        if (me.kind === "pusher") cue(me.kind, skill.id === "charger" ? "Charge" : skill.id === "surge" ? "Block" : "Slash", skill.id === "charger" ? 900 : 800, tgt, fs);
        // Trippy: offensive skills get punch variants, Ant Strength a glowing fist
        if (me.kind === "trippy") {
          const v = TRIPPY_SKILL_MOVES[skill.id];
          if (v) cue(me.kind, v[0], v[1], tgt, fs);
        }
        if (skill.id === "waltz") {
          const t = one();
          if (t) hitEnemy(me, t, 1.25, fs);
          const allies = living(fs, "party").filter((f) => f.id !== me.id).slice(0, 2);
          for (const a of allies) buff(a, "waltz", 2, { atk: 0.2, agi: 0.1 });
          pushLog("Two allies move like the shot was a song.");
        } else if (skill.id === "dad") {
          for (let i = 0; i < 4; i++) {
            const pool = foes();
            if (!pool.length) break;
            const t = pool[Math.floor(Math.random() * pool.length)];
            hitEnemy(me, t, 0.62, fs);
            if (t.vigor > 0 && Math.random() < 0.3) t.stun = Math.max(t.stun, 1);
          }
          const t = one();
          if (t && t.vigor > 0 && !t.boss && !t.mini && Math.random() < 0.8) {
            t.vigor = Math.max(1, Math.floor(t.vigor * 0.5));
            t.sunder = Math.max(t.sunder, 2); // blurb says sunder; strike() reads this
            pushLog(`${t.name} is cut in half where it counts. Sundered.`);
          }
        } else if (skill.id === "scourge") {
          for (const t of foes()) {
            hitEnemy(me, t, 1.05, fs);
            if (Math.random() < 0.2) t.confuse = Math.max(t.confuse, 2);
            buff(t, "scourge", 3, { atk: -0.1, def: -0.2, pre: -0.2 });
          }
        } else if (skill.id === "barrage") {
          for (let i = 0; i < 6; i++) {
            const pool = foes();
            if (!pool.length) break;
            hitEnemy(me, pool[Math.floor(Math.random() * pool.length)], 0.4, fs);
          }
        } else if (skill.id === "pierce") {
          for (const t of foes().slice(0, 3)) hitEnemy(me, t, 1.35, fs);
        } else if (skill.id === "wrath") {
          me.channel = true;
          pushLog("Warden takes a breath and lines up the next shot.");
        } else if (skill.id === "half") {
          for (const t of foes().slice(0, 3)) {
            hitEnemy(me, t, 1.05, fs);
            if (Math.random() < 0.25 && t.vigor > 0) hitEnemy(me, t, 0.5, fs);
          }
          me.gauge = Math.min(100, me.gauge + 15);
        } else if (skill.id === "charger") {
          me.gauge = Math.min(100, me.gauge + 50);
          const t = one();
          // Charger FILLS the gauge; the full-gauge execute belongs to
          // the next attack, not this charging hit (it used to consume
          // the gauge it just filled and execute on the spot).
          if (t) hitEnemy(me, t, 0.45, fs, { keepGauge: true });
          pushLog(`Sword gauge ${me.gauge}.`);
        } else if (skill.id === "surge") {
          for (const t of foes().slice(0, 4)) {
            hitEnemy(me, t, 0.9, fs);
            if (t.vigor > 0) t.poison = Math.max(t.poison, 3);
          }
          pushLog("The sheath leaves a bleed.");
        } else if (skill.id === "elemental") {
          const t = one();
          if (t) {
            const affinity = me.level >= 35 ? 1.15 : 1;
            hitEnemy(me, t, 1.55 * affinity, fs);
            if (t.vigor > 0) {
              if (Math.random() < 0.5) {
                t.burn = 3;
                playSfx("Fireball Cast");
                pushLog("Burn.");
              } else {
                t.stun = Math.max(t.stun, 1);
                playSfx("Ice Shard Cast");
                pushLog("Freeze.");
              }
            }
          }
        } else if (skill.id === "dance") {
          me.critBonus += 0.2;
          for (const t of foes()) hitEnemy(me, t, 0.9, fs);
          me.critBonus -= 0.2;
        } else if (skill.id === "fury") {
          me.gauge = 100;
          const t = one();
          if (t) {
            hitEnemy(me, t, 1.2, fs);
            if (t.vigor > 0) {
              me.gauge = 100;
              hitEnemy(me, t, 1.2, fs);
            }
          }
        } else if (skill.id === "trouble") {
          const t = one();
          if (t) {
            hitEnemy(me, t, 0.8, fs);
            if (t.vigor > 0) hitEnemy(me, t, 0.8, fs);
            if (t.vigor > 0) buff(t, "daze", 2, { agi: -0.3, pre: -0.1 });
          }
        } else if (skill.id === "tonic") {
          for (const a of living(fs, "party")) {
            const heal = Math.round(a.vigorMax * 0.4);
            a.vigor = Math.min(a.vigorMax, a.vigor + heal);
            float(`+${heal}`, "heal", a.id);
          }
          pushLog("Trippy Toppy Tonic washes the party.");
          playSfx("Healing Potion Drink", "heal");
        } else if (skill.id === "fortify") {
          me.fortify = true;
          pushLog("Trippy is ready to take the next blow meant for the others.");
        } else if (skill.id === "ant") {
          buff(me, "ant", 3, { atk: 0.5 });
          pushLog("Ant strength. The gloves get mean.");
        } else if (skill.id === "pound") {
          for (const t of foes()) {
            hitEnemy(me, t, 1.05, fs);
            if (t.vigor > 0) buff(t, "pound", 2, { atk: -0.2 });
          }
        } else if (skill.id === "shield") {
          const pool = Math.round(me.vigorMax * 0.35);
          set({ shield: get().shield + pool, shieldTurns: 3 });
          pushLog(`A shell for ${pool} vigor.`);
        }
      });
    },

    cover: () => {
      commit((fs, me) => {
        me.cover = true;
        if (me.kind === "trippy" && me.level >= 35) me.reflect = true;
        me.div = Math.min(me.divMax, me.div + Math.round(me.divMax * 0.1));
        playSfx(me.kind === "pusher" ? "Shield Block" : "Roll Dodge", "ui");
        cue(me.kind, me.kind === "pusher" ? "Block" : "Dodge", 750);
        pushLog(`${me.name} covers. Incoming harm is halved once.`);
        void fs;
      }, false);
    },

    skip: () => {
      const s = get();
      if (s.phase !== "choose" || s.contextLost) return;
      click();
      const queue = [...s.queue];
      const id = queue.shift();
      if (!id) return;
      const insert = Math.min(1, queue.length);
      queue.splice(insert, 0, id);
      const fs = s.fighters.map((f) => ({ ...f }));
      const me = fs.find((f) => f.id === id);
      if (me) me.div = Math.min(me.divMax, me.div + Math.round(me.divMax * 0.06));
      set({ queue, fighters: fs, chain: 0, spellOpen: false });
      pushLog(`${me?.name ?? "They"} switches off and recovers a step.`);
      beginTurn();
    },

    flee: () => {
      const s = get();
      if (s.phase !== "choose" || s.contextLost) return;
      const foes = living(s.fighters, "enemy");
      const avgE = foes.reduce((a, f) => a + f.level, 0) / Math.max(1, foes.length);
      const avgP = HERO_ORDER.reduce((a, id) => a + s.party[id].level, 0) / 3;
      let chance = 0.6 * (avgP / Math.max(1, avgE));
      if (foes.some((f) => f.boss)) chance *= 0.35;
      chance = Math.max(0.18, Math.min(0.85, chance));
      if (Math.random() < chance) {
        clearTimers();
        sim.safeUntil = performance.now() + 1600;
        sim.z = Math.min(12, sim.z + 3);
        set({
          phase: "explore",
          fighters: [],
          queue: [],
          party: copyBack(s.fighters),
          encounterId: null,
          targetId: null,
          spellOpen: false,
          chain: 0,
          shield: 0,
          shieldTurns: 0,
          lordTurns: 0,
          summoned: false,
          escalated: false,
        });
        note("You regroup and slip back.");
        playSfx("Portal Whoosh");
        return;
      }
      pushLog("They don't let you leave.");
      playSfx("Trap Snap", "miss");
      rotate();
      beginTurn();
    },

    usePotion: () => {
      const s = get();
      // Round 21: held in world/battle; the DOM Halted menu may still
      // dose (visible, watch stays paused, Resume stays blocked).
      if (s.contextLost && s.phase !== "pause") return;
      if (s.items.potion <= 0) return note("No potions.");
      const nameOf = (id: HeroId) => (id === "warden" ? "Warden" : id === "pusher" ? "Pusher S" : "Trippy");
      if (s.phase === "choose") {
        const me0 = current(s);
        if (!me0 || me0.side !== "party") return;
        // Truthful heal: only what actually lands, and a full-vigor actor
        // does not waste the potion (or the turn).
        const actual = Math.min(me0.vigorMax, me0.vigor + Math.round(me0.vigorMax * 0.35)) - me0.vigor;
        if (actual <= 0) return note(`${me0.name} is already at full vigor.`);
        commit((fs, me) => {
          me.vigor = Math.min(me.vigorMax, me.vigor + Math.round(me.vigorMax * 0.35));
          set({ items: { ...get().items, potion: get().items.potion - 1 } });
          pushLog(`${me.name} takes a potion. +${actual}.`);
          float(`+${actual}`, "heal", me.id);
          playSfx("Healing Potion Drink", "heal");
          void fs;
        });
        return;
      }
      if (s.phase === "pause" || s.phase === "explore") {
        // Paused mid-battle the fighters are the live party; healing the
        // stale pre-battle s.party wasted the potion (copyBack overwrote
        // it on flee/end) while the toast claimed +94. Heal the most hurt
        // fighter (a downed one can be lifted), sync s.party from the
        // fighters so the pause menu and any battle save show live health.
        const live = s.fighters.filter((f) => f.side === "party");
        if (live.length) {
          // Living first: auto-potion used to revive a downed hero when
          // the player meant to heal a hurt living one. Revive only
          // when no living hero needs it (explicit by elimination).
          const hurtLiving = live.filter((f) => f.vigor > 0 && f.vigor < f.vigorMax);
          const pool = hurtLiving.length ? hurtLiving : live;
          const target = pool.slice().sort((a, b) => a.vigor / a.vigorMax - b.vigor / b.vigorMax)[0];
          const actual = Math.min(target.vigorMax, target.vigor + Math.round(target.vigorMax * 0.35)) - target.vigor;
          if (actual <= 0) return note("Everyone is already at full vigor.");
          const fighters = s.fighters.map((f) => (f.id === target.id ? { ...f, vigor: f.vigor + actual } : f));
          // A revived fighter must rejoin the turn queue now, not whenever
          // the next syncQueue happens to run: until then they were absent
          // from the turn-order display yet targetable (enemies pick the
          // lowest vigor, so the revived hero was re-downed before acting).
          // Put them next — or first when an enemy turn was about to resume,
          // so they act before that enemy can target them again; the enemy
          // keeps its turn right after. Clear their acted mark so a chain
          // can hand them the turn too.
          let queue = syncQueue(fighters, [...s.queue]);
          if (target.vigor <= 0) {
            acted.delete(target.id);
            queue = queue.filter((id) => id !== target.id);
            if (s.phase === "pause" && s.pausedFrom === "enemy") queue.unshift(target.id);
            else queue.splice(Math.min(1, queue.length), 0, target.id);
          }
          set({
            fighters,
            queue,
            party: copyBack(fighters),
            items: { ...s.items, potion: s.items.potion - 1 },
          });
          playSfx("Healing Potion Drink", "heal");
          // A downed hero cannot drink: say the potion got them back up
          // (pre-downed before the fight, or dropped during it).
          note(
            target.vigor <= 0
              ? `${nameOf(target.id as HeroId)} is back up. +${actual} vigor.`
              : `${nameOf(target.id as HeroId)} drinks. +${actual}.`,
          );
          return;
        }
        const party = { ...s.party };
        const hurtLivingIds = HERO_ORDER.filter(
          (hid) => party[hid].vigor > 0 && party[hid].vigor < heroStats(hid, party[hid].level, s.flags).vigorMax,
        );
        const id = (hurtLivingIds.length ? hurtLivingIds : HERO_ORDER).slice().sort(
          (a, b) =>
            party[a].vigor / heroStats(a, party[a].level, s.flags).vigorMax -
            party[b].vigor / heroStats(b, party[b].level, s.flags).vigorMax,
        )[0];
        const max = heroStats(id, party[id].level, s.flags).vigorMax;
        const actual = Math.min(max, party[id].vigor + Math.round(max * 0.35)) - party[id].vigor;
        if (actual <= 0) return note("Everyone is already at full vigor.");
        const wasDown = party[id].vigor <= 0;
        party[id] = { ...party[id], vigor: party[id].vigor + actual };
        set({ party, items: { ...s.items, potion: s.items.potion - 1 } });
        playSfx("Healing Potion Drink", "heal");
        note(wasDown ? `${nameOf(id)} is back up. +${actual} vigor.` : `${nameOf(id)} drinks. +${actual}.`);
        return;
      }
      note("Not now.");
    },

    useAntidote: () => {
      const s = get();
      if (s.contextLost && s.phase !== "pause") return;
      if (s.items.antidote <= 0) return note("No antidote.");
      if (s.phase === "choose") {
        const me = current();
        if (!me || me.side !== "party" || me.vigor <= 0 || me.poison <= 0) return note("No poison to clear.");
        commit((fs, actor) => {
          actor.poison = 0;
          set({ items: { ...get().items, antidote: get().items.antidote - 1 } });
          playSfx("Healing Potion Drink", "heal");
          pushLog(`${actor.name} chews an antidote. Poison cleared.`);
          float("poison cleared", "heal", actor.id);
          void fs;
        });
        return;
      }
      if (s.phase === "pause" || s.phase === "explore") {
        // Feedback in every phase (was a silent no-op outside choose):
        // clear the most-poisoned living hero, or say there is none.
        // Dead heroes keep their poison counter but cannot chew: the
        // most-poisoned pick used to waste the antidote on a corpse while
        // a living poisoned hero kept ticking. Vigor is the liveness test.
        // Round 9: poison is carried on the party out of battle, so in
        // explore (fighters cleared) the party copy is the source — the
        // old fighters-only read always said "No poison" out here.
        const nameOf = (id: HeroId) => (id === "warden" ? "Warden" : id === "pusher" ? "Pusher S" : "Trippy");
        const inBattle = s.fighters.some((f) => f.side === "party");
        const candidates = inBattle
          ? s.fighters.filter((f) => f.side === "party").map((f) => ({ id: f.id as HeroId, vigor: f.vigor, poison: f.poison }))
          : HERO_ORDER.map((id) => ({ id, vigor: s.party[id].vigor, poison: s.party[id].poison ?? 0 }));
        const live = candidates.filter((c) => c.vigor > 0 && c.poison > 0);
        if (!live.length) return note("No poison to clear.");
        const target = live.slice().sort((a, b) => b.poison - a.poison)[0];
        set({
          fighters: s.fighters.map((f) => (f.id === target.id ? { ...f, poison: 0 } : f)),
          party: { ...s.party, [target.id]: (({ poison: _cleared, ...rest }) => rest)(s.party[target.id]) },
          items: { ...s.items, antidote: s.items.antidote - 1 },
        });
        playSfx("Healing Potion Drink", "heal");
        note(`${nameOf(target.id)} chews an antidote. Poison cleared.`);
        return;
      }
      note("Not now.");
    },

    pickTarget: (id) => {
      const s = get();
      if (s.contextLost) return;
      const f = s.fighters.find((x) => x.id === id);
      if (!f || f.side !== "enemy") return note("Pick a foe to target.");
      if (f.vigor <= 0) return note("That foe is already down.");
      if (s.phase !== "choose") return note("Targets change on your turn.");
      set({ targetId: id });
    },

    answerQte: (digit) => {
      const s = get();
      // Round 26: + hidden/Save-Load — pad/key/click behind either
      // resolved the prompt unseen while its window was held.
      if (s.contextLost || s.saveMenu || (typeof document !== "undefined" && document.hidden)) return; // round 21: prompt held, window paused with it
      if (s.phase === "qte") {
        click();
        if (digit === s.qteDigit) successChain();
        else failChain();
        return;
      }
      if (s.phase === "fieldqte" && s.field) {
        click();
        qteWindow = null;
        if (digit !== s.field.digit) {
          clearTimers();
          failField(s.field.id);
          return;
        }
        const step = s.field.step + 1;
        if (step >= s.field.steps) {
          clearTimers();
          winField(s.field.id);
          return;
        }
        const next = 1 + Math.floor(Math.random() * 4);
        // qteDigit drives the ears-only cue pitch; leaving it at step 1's
        // digit played the wrong pitch for every later field-QTE step
        set({ field: { ...s.field, step, digit: next }, qteDigit: next });
        clearTimers();
        qteSeq += 1;
        set({ qteSeq });
      }
    },

    tick: (dt) => {
      // Round 22 timer guard: a negative/NaN frame delta rewound
      // or NaN-poisoned the watch; watchDelta guards its callers,
      // the store now guards itself too.
      if (!Number.isFinite(dt) || dt <= 0) return;
      const s = get();
      // The watch runs during travel and battle — both QTE kinds included.
      // It pauses for talk and the menu (pause), and never runs before the
      // party assets have settled.
      // Round 20: context loss in talk/title/saveMenu never auto-paused
      // (setTabHidden only pauses run phases), so advancing talk or
      // starting a run while graphics were lost ticked the watch blind
      // behind a banner claiming it was paused. Gate here directly.
      if (!s.assetsReady || s.autoPaused || s.contextLost || s.saveMenu) return;
      if (s.phase !== "explore" && s.phase !== "choose" && s.phase !== "enemy" && s.phase !== "qte" && s.phase !== "fieldqte") return;
      // Keep a full-precision clock outside the store. The store value is only
      // committed every 250ms bucket; subtracting a ~16ms frame from the stale
      // committed value never crossed a bucket, so the watch froze at 20:00.
      if (preciseRemaining === null || Math.abs(preciseRemaining - s.remainingMs) >= 250) {
        preciseRemaining = s.remainingMs;
      }
      const remainingMs = Math.max(0, preciseRemaining - dt * 1000);
      preciseRemaining = remainingMs;
      const stage = crackOf(remainingMs, s.durationMs);
      if (stage > s.crackSeen) {
        playSfx("Block Break Shatter", "crack");
        set({ crackSeen: stage, remainingMs });
      } else if (Math.floor(remainingMs / 250) !== Math.floor(s.remainingMs / 250)) {
        set({ remainingMs });
      }
      if (remainingMs <= 0) {
        clearTimers();
        set({
          phase: "gameover",
          toast: null,
          floats: [],
          failReason: "timer",
          joke: JOKES[s.region],
          remainingMs: 0,
          party: s.fighters.length ? copyBack(s.fighters) : s.party,
        });
      }
    },
  };

  function nearestSpot(s: GameStore) {
    let best: { id: string; kind: string; x: number; z: number; label: string } | null = null;
    let bestD = Infinity;
    for (const spot of SPOTS[s.region]) {
      if (spot.id === "hilt" && !s.flags.burned) continue;
      const reach = spot.id === "esmeralda" || spot.id === "walter" ? 3.2 : 2.5;
      const d = Math.hypot(spot.x - sim.x, spot.z - sim.z);
      if (d < reach && d < bestD) {
        best = spot;
        bestD = d;
      }
    }
    return best;
  }

  function refillMaxes(flags: Flags) {
    const party = { ...get().party };
    for (const id of HERO_ORDER) {
      const before = party[id];
      const stats = heroStats(id, before.level, flags);
      party[id] = {
        ...before,
        vigor: before.vigor <= 0 ? 0 : Math.min(stats.vigorMax, before.vigor + Math.round(stats.vigorMax * 0.1)),
        div: Math.min(stats.divMax, before.div + Math.round(stats.divMax * 0.1)),
      };
    }
    set({ party });
  }

  function openField(id: string, steps: number) {
    const digit = 1 + Math.floor(Math.random() * 4);
    qteSeq += 1;
    set({ phase: "fieldqte", field: { id, step: 0, steps, digit }, qteDigit: digit, qteSeq });
  }

  function winField(id: string) {
    const s = get();
    if (id === "fish") {
      const party = { ...s.party };
      const catches = s.marks.filter((m) => m.startsWith("Fish caught")).length;
      if (catches >= 3) {
        set({ phase: "explore", field: null });
        note("The shallows are fished out. The pond keeps the rest.");
        playSfx("Water Splash");
        return;
      }
      const livingIds = HERO_ORDER.filter((hid) => party[hid].vigor > 0);
      const hid = (livingIds.length ? livingIds : HERO_ORDER).slice().sort((a, b) => party[a].vigor - party[b].vigor)[0];
      const max = heroStats(hid, party[hid].level, s.flags).vigorMax;
      const healed = party[hid].vigor > 0 ? Math.min(max, party[hid].vigor + 50) - party[hid].vigor : 0;
      party[hid] = { ...party[hid], vigor: party[hid].vigor + healed };
      const marks = new Set(s.marks);
      marks.add("Line cast");
      marks.add(`Fish caught ${catches + 1}`);
      set({
        phase: "explore",
        field: null,
        party,
        items: gainItem(s.items, "potion"),
        marks: [...marks],
      });
      note(`A fish. +${healed} vigor, and a potion for later.`);
      playSfx("Water Splash");
      playSfx("Healing Potion Drink", "heal");
      return;
    }
    if (id === "pillars") {
      const flags = { ...s.flags, wisdom: true };
      set({ phase: "explore", field: null, flags });
      note("The pillars answer. Precision sharpens.");
      playSfx("Shrine Bells Chime");
      return;
    }
    if (id === "spikes") {
      set({ phase: "explore", field: null, defeated: [...s.defeated, "spikes"] });
      note("You clear the spikes.");
      playSfx("Quest Complete Chime", "ui");
    }
  }

  function failField(id: string) {
    if (get().phase !== "fieldqte") return;
    if (id === "spikes") {
      const s = get();
      const party = { ...s.party };
      const loss = Math.max(8, Math.round(party.warden.vigor * 0.12));
      party.warden = { ...party.warden, vigor: Math.max(0, party.warden.vigor - loss) };
      set({ phase: "explore", field: null, party, defeated: [...s.defeated, "spikes"] });
      if (party.warden.vigor <= 0 && party.pusher.vigor <= 0 && party.trippy.vigor <= 0) {
        set({ phase: "gameover", toast: null, floats: [], failReason: "wipe", joke: JOKES[s.region] });
        return;
      }
      note(`The spikes catch Warden for ${loss}.`);
      playSfx("Trap Snap", "hurt");
      if (party.warden.vigor <= 0) note("Warden is down. A potion, or the next region, can lift him.");
      return;
    }
    set({ phase: "explore", field: null });
    playSfx("Trap Snap", "miss");
    note(id === "fish" ? "The fish slips the line." : "The arch stays mute.");
  }
});

// Announce synth stand-in sound once instead of failing silently.
onAudioFallback(() => {
  if (!useGame.getState().audioNotice) {
    useGame.setState({
      audioNotice: "A sound file could not load, so backup tones will cover for it.",
    });
  }
});

export function crackStage(remaining: number, duration: number) {
  return crackOf(remaining, duration);
}

export function formatTime(ms: number) {
  // The full dose is five hours: 300:00 read as a broken clock. Hours
  // get H:MM:SS; junk/negative input clamps to 0:00 instead of NaN:NaN.
  const s = Math.ceil(Math.max(0, Number.isFinite(ms) ? ms : 0) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const ss = r.toString().padStart(2, "0");
  return h > 0 ? `${h}:${m.toString().padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function tryEncounter(): boolean {
  const s = useGame.getState();
  if (s.phase !== "explore") return false;
  if (performance.now() < sim.safeUntil) return false;
  const list = ENCOUNTERS[s.region];
  for (const enc of list) {
    if (s.defeated.includes(enc.id)) continue;
    if (enc.id === "c-lord" && !s.flags.lab) continue;
    const off = sim.foeOff[enc.id];
    const d = Math.hypot(enc.x + (off?.x ?? 0) - sim.x, enc.z + (off?.z ?? 0) - sim.z);
    if (d < 2.35) {
      startEncounter(enc.id);
      return true;
    }
  }
  return false;
}

/** A gate guardian (f-beast, g-spirit) blocks the exit at z -27.2, but it
 *  stands off the path, so a player pressing on the gate (or pressing E)
 *  could be 3-6 m away and never inside the 2.35 m trigger. */
export function tryGuardEncounter(id: string, reach = Infinity): boolean {
  const s = useGame.getState();
  if (s.phase !== "explore" || performance.now() < sim.safeUntil || s.defeated.includes(id)) return false;
  const enc = ENCOUNTERS[s.region].find((e) => e.id === id);
  if (!enc || Math.hypot(enc.x - sim.x, enc.z - sim.z) > reach) return false;
  startEncounter(id);
  return true;
}

export const GUARDS = new Set(["f-beast", "g-spirit"]);

export function tryExit() {
  const s = useGame.getState();
  if (s.phase !== "explore") return;
  if (sim.z > -29.2) return;
  const why = blocked(s.region, sim.z, s.flags, s.defeated);
  if (why) {
    sim.z = -28.6;
    return;
  }
  const idx = ORDER.indexOf(s.region);
  if (idx < 0 || idx >= ORDER.length - 1) {
    sim.z = -28.6;
    return;
  }
  const next = ORDER[idx + 1];
  const marks = new Set(s.marks);
  marks.add(`${s.region} cleared`);
  const party = { ...s.party };
  for (const id of HERO_ORDER) {
    const max = heroStats(id, party[id].level, s.flags);
    party[id] = { ...party[id], vigor: max.vigorMax, div: max.divMax };
  }
  resetSim(0, 11, 0);
  playSfx(next === "castle" ? "Secret Door Reveal" : "Portal Whoosh");
  useGame.setState({ region: next, party, marks: [...marks], toast: `${next === "pond" ? "Pond bank" : next === "grass" ? "Yellow reach" : "The castle"}.` });
  const save = {
    v: 1 as const,
    region: next,
    party,
    items: s.items,
    flags: s.flags,
    defeated: s.defeated,
    marks: [...marks],
    remainingMs: s.remainingMs,
    durationMs: s.durationMs,
    dose: s.dose,
    x: 0,
    z: 11,
    yaw: 0,
    contrast: s.contrast,
  };
  writeAuto(save);
  useGame.setState({ hasSave: true, saves: listSaves() });
  const regionTalk = () => {
    const st = useGame.getState();
    // Round 22: pause/context loss inside the 600ms window ate
    // the region talk forever (flag unset, no re-trigger) — defer
    // like the forest intro instead of dropping it.
    if (st.region !== next) return;
    // Round 24: battle/talk starting in the window ate the talk
    // forever (phase !== explore returned, flag unset, no
    // re-trigger). Defer until back in explore; only terminal /
    // title phases drop it. uiLater below: pause clearWallTimers
    // cancelled the old later() timer before defer could run.
    if (st.phase === "title" || st.phase === "gameover" || st.phase === "success") return;
    if (st.contextLost || st.saveMenu || st.phase !== "explore") { uiLater(regionTalk, 800); return; }
    const flags = { ...useGame.getState().flags };
    if (next === "pond" && !flags.pondTalk) {
      flags.pondTalk = true;
      useGame.setState({ flags });
      useGame.setState({ phase: "talk", talk: TALKS.pond, talkIndex: 0, afterTalk: "explore" });
    } else if (next === "grass" && !flags.grassTalk) {
      flags.grassTalk = true;
      useGame.setState({ flags });
      useGame.setState({ phase: "talk", talk: TALKS.grass, talkIndex: 0, afterTalk: "explore" });
    } else if (next === "castle" && !flags.castleTalk) {
      flags.castleTalk = true;
      useGame.setState({ flags });
      useGame.setState({ phase: "talk", talk: TALKS.castle, talkIndex: 0, afterTalk: "explore" });
    }
  };
  uiLater(regionTalk, 600);
}

function startEncounter(id: string) {
  const s = useGame.getState();
  const enc = ENCOUNTERS[s.region].find((e) => e.id === id);
  if (!enc) return;
  acted.clear();
  const heroes = HERO_ORDER.map((hid) => heroFighter(hid, s.party[hid].level, s.party[hid].vigor, s.party[hid].div, s.flags, s.party[hid].poison ?? 0)).filter((f) => f.vigor > 0);
  if (!heroes.length) {
    useGame.setState({ phase: "gameover", toast: null, floats: [], failReason: "wipe", joke: JOKES[s.region] });
    return;
  }
  const foes = enc.foes.map((f, i) => enemyBuild(f.kind, f.level, `-${i}`));
  const lord = foes.find((f) => f.boss);
  if (lord) {
    lord.buffs.push({ id: "lord-atk", turns: 99, atk: 0.2, def: 0, agi: 0, pre: 0 });
    for (const h of heroes) h.buffs.push({ id: "lord-def", turns: 99, atk: 0, def: -0.2, agi: 0, pre: 0 });
  }
  const fighters = [...heroes, ...foes];
  const queue = fighters.slice().sort((a, b) => b.agi - a.agi).map((f) => f.id);
  sim.arenaX = sim.x;
  sim.arenaZ = sim.z;
  sim.snap = true;
  useGame.setState({
    phase: "choose",
    fighters,
    queue,
    encounterId: id,
    targetId: foes[0]?.id ?? null,
    chain: 0,
    log: lord ? ["He buffs his own attack and thins your defense."] : ["Contact."],
    spellOpen: false,
    shield: 0,
    shieldTurns: 0,
    lordTurns: 0,
    summoned: false,
    escalated: false,
    floats: [],
  });
  if (foes.some((f) => f.boss || f.mini)) playSfx("Boss Entrance Stomp");
  else if (foes.some((f) => f.kind === "imp" || f.kind === "spore")) playSfx("Spore Imp Giggle", "ui");
  else playSfx("Sword Clash", "ui");
  const kickoffId = id;
  const kickoff = () => {
    const now = useGame.getState();
    if (now.encounterId !== kickoffId) return;
    // Round 22: Halt/hide/context loss inside the 40ms window
    // paused the phase, the guard failed, and resume landed in
    // choose with beginTurn never called — an enemy queue head
    // soft-locked the fight. Defer until truly back in choose.
    if (now.contextLost || now.saveMenu || now.phase === "pause" || (typeof document !== "undefined" && document.hidden)) { later(kickoff, 400); return; } // round 25: + hidden
    if (now.phase === "choose") kickoffTurn();
  };
  later(kickoff, 40);
}

export function movementBlocked(): string | null {
  const s = useGame.getState();
  return blocked(s.region, sim.z, s.flags, s.defeated);
}

export { TRIAL_MS, FULL_MS };

// Toasts expire on their own, and damage numbers never outlive the fight
// (they used to be cleared by timers that clearTimers() cancelled).
let toastTimer = 0;
useGame.subscribe((s, prev) => {
  if (s.toast && (s.toast !== prev.toast || s.toastSeq !== prev.toastSeq)) {
    window.clearTimeout(toastTimer);
    const text = s.toast;
    const seq = s.toastSeq;
    const expire = () => {
      const st = useGame.getState();
      if (st.toast !== text || st.toastSeq !== seq) return;
      // The pause menu shows the toast (potion result); don't expire it
      // unseen under the menu.
      if (st.phase === "pause" || st.contextLost || st.saveMenu || (typeof document !== "undefined" && document.hidden)) { // round 24: + hidden tab
        toastTimer = window.setTimeout(expire, 2600);
        return;
      }
      useGame.setState({ toast: null });
    };
    toastTimer = window.setTimeout(expire, 2600);
  }
  const battle = (p: string) => p === "choose" || p === "enemy" || p === "qte";
  if (s.phase !== prev.phase && s.floats.length && (!battle(s.phase) || !battle(prev.phase)) && s.phase !== "pause") {
    useGame.setState({ floats: [] });
  }
  if (s.victory && battle(s.phase) && !battle(prev.phase)) useGame.setState({ victory: null });
});
