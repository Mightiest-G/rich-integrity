// Rich Integrity save slots (UI plan v0.8 build handoff, owner decisions Dec 5, 2026).
// One load-only autosave row plus three manual slots. The old single key
// "rich-integrity-v1" is migrated once, and only removed after the copy reads
// back field-for-field identical.
import { EMPTY_FLAGS, ENCOUNTERS, SPOTS } from "./data.ts";
import { heroStats } from "./stats.ts";
import type { Dose, Flags, HeroId, HeroState, Items, RegionId } from "./types.ts";

export const LEGACY_KEY = "rich-integrity-v1";
export const AUTO_KEY = "rich-integrity-v1-auto";
export const SLOT_KEYS = ["rich-integrity-v1-slot-1", "rich-integrity-v1-slot-2", "rich-integrity-v1-slot-3"] as const;
export const SLOT_COUNT = 3;

export type Save = {
  v: 1;
  region: RegionId;
  party: Record<HeroId, HeroState>;
  items: Items;
  flags: Flags;
  defeated: string[];
  marks: string[];
  remainingMs: number;
  durationMs: number;
  dose: Dose;
  x: number;
  z: number;
  yaw: number;
  contrast: boolean;
  /** write time (ms since epoch); 0 = migrated from the old one-key save, time unknown */
  savedAt?: number;
  /** write counter across all four rows; breaks savedAt ties */
  seq?: number;
};

/** "auto" is the load-only autosave row; 0, 1, 2 are manual slots 1-3. */
export type SaveWhere = "auto" | 0 | 1 | 2;
export type SaveStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type SaveRows = { auto: Save | null; slots: (Save | null)[] };

function storage(st?: SaveStorage | null): SaveStorage | null {
  if (st) return st;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function isSlot(n: unknown): n is 0 | 1 | 2 {
  return n === 0 || n === 1 || n === 2;
}

export function keyOf(where: SaveWhere): string {
  if (where === "auto") return AUTO_KEY;
  if (!isSlot(where)) throw new Error(`no save row ${String(where)}`);
  return SLOT_KEYS[where];
}

const REGIONS: RegionId[] = ["forest", "pond", "grass", "castle"];
const HERO_IDS: HeroId[] = ["warden", "pusher", "trippy"];
const FLAG_KEYS = [
  "vines", "fungi", "amulet", "burned", "hilt", "wisdom", "armor", "lab",
  "intro", "pondTalk", "grassTalk", "castleTalk", "grannyCookie", "grannyGift",
] as const;
const ENCOUNTER_IDS = new Set(Object.values(ENCOUNTERS).flatMap((list) => list.map((e) => e.id)));
/** One-time spots record themselves in `defeated` too (chest/bark/vial/
 *  spikes). Round 10 HIGH: the parser kept only encounter ids, so those
 *  four were dropped on every load and could be farmed forever. */
export const ONE_TIME_SPOT_IDS = Object.values(SPOTS).flatMap((list) =>
  list.filter((sp) => ["chest", "bark", "vial", "spikes"].includes(sp.kind)).map((sp) => sp.id),
);
const DEFEATED_IDS = new Set([...ENCOUNTER_IDS, ...ONE_TIME_SPOT_IDS]);
/** The only two watch lengths a v1 save can legitimately carry. */
export const DOSE_MS: Record<Dose, number> = { trial: 20 * 60 * 1000, full: 300 * 60 * 1000 };
const LEVEL_MAX = 50; // grantXp stops levelling here
const ITEM_MAX = 99;
const XP_MAX = 5000;
/** Walkable bounds per region (scene BOUNDS); a save outside them is tampered. */
const BOUNDS: Record<RegionId, { minX: number; maxX: number; minZ: number; maxZ: number }> = {
  forest: { minX: -8, maxX: 8, minZ: -32, maxZ: 14 },
  pond: { minX: -8, maxX: 8, minZ: -32, maxZ: 14 },
  grass: { minX: -8, maxX: 8, minZ: -32, maxZ: 14 },
  castle: { minX: -3.3, maxX: 3.3, minZ: -32, maxZ: 14 },
};

function finite(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

export type ParsedSave = {
  save: Save | null;
  /** human-readable repairs/rejection reasons, empty for a clean save */
  issues: string[];
};

/**
 * Parse + validate a stored save (Dec 28 third playtest: the parser used to
 * accept tampered values verbatim — level 999, a watch longer than the
 * dose, negative potions, positions outside the world).
 *
 * Core identity fields (version, region, party numbers present and numeric)
 * reject the row when wrong: there is no honest repair for them. Values
 * that are merely out of range are clamped to the game's real limits and
 * reported in `issues` so the UI can say the save was repaired instead of
 * silently applying or silently dropping it. Unknown flags/encounters and
 * non-boolean flags are dropped. A current save round-trips
 * field-for-field with no issues (only savedAt/seq stamps are added on
 * write), and an older save missing newer fields still loads with defaults.
 */
export function parseSaveDetailed(raw: string | null): ParsedSave {
  if (!raw) return { save: null, issues: [] };
  const issues: string[] = [];
  const clamp = (label: string, value: number, min: number, max: number, integer = false) => {
    let v = value;
    if (integer && !Number.isInteger(v)) {
      v = Math.floor(v);
      issues.push(`${label} was not a whole number`);
    }
    if (v < min || v > max) {
      issues.push(`${label} was out of range (${value})`);
      v = Math.max(min, Math.min(max, v));
    }
    return v;
  };
  try {
    const d = JSON.parse(raw) as Save;
    if (!d || typeof d !== "object" || Array.isArray(d) || d.v !== 1) {
      return { save: null, issues: ["not a Rich Integrity save"] };
    }
    if (!REGIONS.includes(d.region) || !d.party || typeof d.party !== "object") {
      return { save: null, issues: ["save region or party is unreadable"] };
    }
    if (!finite(d.remainingMs) || !finite(d.durationMs) || d.remainingMs < 0 || d.durationMs <= 0) {
      return { save: null, issues: ["save watch time is unreadable"] };
    }
    // Flags first: vigor/div ceilings depend on amulet/armor/fungi.
    const flags = {} as Flags;
    if (d.flags && typeof d.flags === "object" && !Array.isArray(d.flags)) {
      for (const key of FLAG_KEYS) {
        const v = (d.flags as Record<string, unknown>)[key];
        if (v === undefined) continue; // older save: applySave fills the default
        if (typeof v === "boolean") flags[key] = v;
        else issues.push(`flag ${key} was not true/false`);
      }
      for (const key of Object.keys(d.flags)) {
        if (!(FLAG_KEYS as readonly string[]).includes(key)) issues.push(`unknown flag ${key} dropped`);
      }
    } else if (d.flags !== undefined) {
      issues.push("save flags were unreadable");
    }
    const fullFlags: Flags = { ...EMPTY_FLAGS, ...flags };
    const party = {} as Save["party"];
    for (const id of HERO_IDS) {
      const h = d.party[id];
      if (!h || !finite(h.level) || !finite(h.xp) || !finite(h.vigor) || !finite(h.div)) {
        return { save: null, issues: [`${id} in the save is unreadable`] };
      }
      const level = clamp(`${id} level`, h.level, 1, LEVEL_MAX, true);
      const stats = heroStats(id, level, fullFlags);
      party[id] = {
        level,
        xp: clamp(`${id} experience`, h.xp, 0, XP_MAX, true),
        vigor: clamp(`${id} vigor`, h.vigor, 0, stats.vigorMax, true),
        div: clamp(`${id} divination`, h.div, 0, stats.divMax, true),
        // Optional (older saves have none): poison carried out of battle,
        // omitted at zero so old saves round-trip field-for-field.
        // Round 15: a present-but-invalid poison is reported, and a
        // fractional poison flooring to 0 is omitted like a real 0.
        ...(() => {
          if (h.poison === undefined) return {};
          if (!finite(h.poison) || h.poison < 0) {
            issues.push(`${id} poison was unreadable`);
            return {};
          }
          const p = clamp(`${id} poison`, h.poison, 0, 99, true);
          return p > 0 ? { poison: p } : {};
        })(),
      };
    }
    let dose: Dose = "trial";
    if (d.dose === "full" || d.dose === "trial") dose = d.dose;
    else if (d.dose !== undefined) issues.push("save dose was unreadable");
    const durationMs = DOSE_MS[dose];
    if (d.durationMs !== durationMs) issues.push("watch length did not match the dose");
    const remainingMs = clamp("watch time left", d.remainingMs, 0, durationMs);
    const item = (label: string, v: unknown) => {
      if (v === undefined) return 0;
      if (!finite(v)) { issues.push(`${label} was unreadable`); return 0; }
      return clamp(label, v, 0, ITEM_MAX, true);
    };
    if (d.items !== undefined && (typeof d.items !== "object" || d.items === null || Array.isArray(d.items))) {
      issues.push("save items were unreadable");
    }
    const strings = (label: string, v: unknown, keep: (s: string) => boolean): string[] => {
      if (v === undefined) return [];
      if (!Array.isArray(v)) {
        issues.push(`${label} was unreadable`);
        return [];
      }
      const out: string[] = [];
      for (const x of v) {
        if (typeof x === "string" && keep(x)) {
          if (!out.includes(x)) out.push(x);
        } else {
          issues.push(`unknown ${label} entry dropped`);
        }
      }
      return out;
    };
    const b = BOUNDS[d.region];
    // Round 15: present-but-invalid position/facing is reported, not
    // silently teleported to the default spawn.
    if (d.x !== undefined && !finite(d.x)) issues.push("position x was unreadable");
    if (d.z !== undefined && !finite(d.z)) issues.push("position z was unreadable");
    if (d.yaw !== undefined && !finite(d.yaw)) issues.push("facing was unreadable");
    const x = finite(d.x) ? clamp("position x", d.x, b.minX, b.maxX) : 0;
    const z = finite(d.z) ? clamp("position z", d.z, b.minZ, b.maxZ) : 11;
    let yaw = 0;
    if (finite(d.yaw)) {
      yaw = Math.atan2(Math.sin(d.yaw), Math.cos(d.yaw));
      if (Math.abs(yaw - d.yaw) > 1e-9) issues.push("facing was out of range");
    }
    if (d.contrast !== undefined && typeof d.contrast !== "boolean") {
      issues.push("contrast setting was not true/false");
    }
    const save: Save = {
      v: 1,
      region: d.region,
      party,
      items: { potion: item("potions", d.items?.potion), antidote: item("antidotes", d.items?.antidote) },
      flags,
      defeated: strings("defeated encounter", d.defeated, (s) => DEFEATED_IDS.has(s)),
      marks: (() => {
        // Round 15: duplicate marks double-counted fish catches; dedupe
        // like defeated, and report (not silently apply) the 50 cap.
        const kept = [...new Set(strings("mark", d.marks, (s) => /^[\w \u2019'-]{1,40}$/.test(s.trim())))];
        if (kept.length > 50) issues.push("too many marks, extras dropped");
        return kept.slice(0, 50);
      })(),
      remainingMs,
      durationMs,
      dose,
      x,
      z,
      yaw,
      contrast: d.contrast === true,
    };
    if (d.savedAt !== undefined) {
      // Future-dated stamps would win newestSave() forever (tamper).
      if (finite(d.savedAt) && d.savedAt >= 0 && d.savedAt <= Date.now() + 60_000) save.savedAt = d.savedAt;
      else issues.push("save time was unreadable");
    }
    if (d.seq !== undefined) {
      if (finite(d.seq) && d.seq >= 0 && d.seq <= 1_000_000) save.seq = Math.floor(d.seq);
      else issues.push("save order stamp was unreadable");
    }
    return { save, issues };
  } catch {
    return { save: null, issues: ["save data is damaged"] };
  }
}

export function parseSave(raw: string | null): Save | null {
  return parseSaveDetailed(raw).save;
}

export function readAt(where: SaveWhere, st?: SaveStorage | null): Save | null {
  const s = storage(st);
  if (!s) return null;
  try {
    return parseSave(s.getItem(keyOf(where)));
  } catch {
    return null;
  }
}

/** Like readAt, but also reports repairs, and whether a row exists at all
 *  (a damaged row must be announced, not silently shown as Empty). */
export function readAtDetailed(
  where: SaveWhere,
  st?: SaveStorage | null,
): ParsedSave & { present: boolean } {
  const s = storage(st);
  if (!s) return { save: null, issues: [], present: false };
  try {
    const raw = s.getItem(keyOf(where));
    return { ...parseSaveDetailed(raw), present: raw !== null };
  } catch {
    return { save: null, issues: ["save data is damaged"], present: true };
  }
}

const ROW_LABELS: Record<string, string> = {
  auto: "Autosave",
  "0": "Slot 1",
  "1": "Slot 2",
  "2": "Slot 3",
};

/** One notice line per damaged/repaired row, for the save screen. */
export function saveNotices(st?: SaveStorage | null): string[] {
  const rows: SaveWhere[] = ["auto", 0, 1, 2];
  const out: string[] = [];
  for (const where of rows) {
    const r = readAtDetailed(where, st);
    if (!r.present || r.issues.length === 0) continue;
    const label = ROW_LABELS[String(where)];
    out.push(
      r.save
        ? `${label} was repaired: ${r.issues.join("; ")}.`
        : `${label} is damaged and cannot be loaded (${r.issues.join("; ")}).`,
    );
  }
  return out;
}

export function listSaves(st?: SaveStorage | null): SaveRows {
  return { auto: readAt("auto", st), slots: [readAt(0, st), readAt(1, st), readAt(2, st)] };
}

export function hasAnySave(st?: SaveStorage | null): boolean {
  const r = listSaves(st);
  return Boolean(r.auto || r.slots.some(Boolean));
}

function nextSeq(st: SaveStorage | null): number {
  const r = listSaves(st);
  return 1 + Math.max(0, ...[r.auto, ...r.slots].map((x) => x?.seq ?? 0));
}

function stamp(save: Save, st: SaveStorage | null, now: number): Save {
  return { ...save, savedAt: now, seq: nextSeq(st) };
}

/** System writes only: region entrance (tryExit), start() checkpoint, after the Lord. */
export function writeAuto(save: Save, now = Date.now(), st?: SaveStorage | null): Save {
  const s = storage(st);
  const out = stamp(save, s, now);
  try { s?.setItem(AUTO_KEY, JSON.stringify(out)); } catch { /* quota/private: game continues unsaved */ }
  return out;
}

/** Manual Save. Only manual slots 1-3 (index 0-2); it can never write the autosave row. */
export function writeSlot(slot: number, save: Save, now = Date.now(), st?: SaveStorage | null): Save {
  if (!isSlot(slot)) throw new Error("manual save must target slot 1-3, never the autosave row");
  const s = storage(st);
  const out = stamp(save, s, now);
  try { s?.setItem(SLOT_KEYS[slot], JSON.stringify(out)); } catch { /* quota/private: caller re-reads rows */ }
  return out;
}

/** Rewrite a row it was loaded from (Retry adds "Dose lost"). Not a player Save. */
export function writeAt(where: SaveWhere, save: Save, now = Date.now(), st?: SaveStorage | null): Save {
  return where === "auto" ? writeAuto(save, now, st) : writeSlot(where, save, now, st);
}

/** Retry default (GM v0.8 review §4): the most recently written of the autosave and the
 *  three manual slots, by write timestamp; seq breaks ties. null = no save at all. */
export function newestSave(st?: SaveStorage | null): { where: SaveWhere; save: Save } | null {
  const r = listSaves(st);
  const rows: { where: SaveWhere; save: Save | null }[] = [
    { where: "auto", save: r.auto },
    { where: 0, save: r.slots[0] },
    { where: 1, save: r.slots[1] },
    { where: 2, save: r.slots[2] },
  ];
  let best: { where: SaveWhere; save: Save } | null = null;
  for (const row of rows) {
    if (!row.save) continue;
    if (!best) {
      best = { where: row.where, save: row.save };
      continue;
    }
    const a = row.save.savedAt ?? 0;
    const b = best.save.savedAt ?? 0;
    if (a > b || (a === b && (row.save.seq ?? 0) > (best.save.seq ?? 0))) best = { where: row.where, save: row.save };
  }
  return best;
}

export type MigrateResult = { status: "none" | "migrated" | "kept" | "invalid"; where?: SaveWhere };

/** One-time move of the old one-key save. Goes to manual slot 1 (or the first empty
 *  row) so a new run's start() autosave cannot overwrite it. The old key is removed
 *  only after the copy reads back with every original field identical. */
export function migrateLegacy(st?: SaveStorage | null): MigrateResult {
  const s = storage(st);
  if (!s) return { status: "none" };
  try {
    const raw = s.getItem(LEGACY_KEY);
    if (raw === null) return { status: "none" };
    const old = parseSave(raw);
    if (!old) return { status: "invalid" };
    const rows = listSaves(s);
    const where: SaveWhere | null = !rows.slots[0] ? 0 : !rows.slots[1] ? 1 : !rows.slots[2] ? 2 : !rows.auto ? "auto" : null;
    if (where === null) return { status: "kept" };
    const copy: Save = { ...old, savedAt: old.savedAt ?? 0, seq: old.seq ?? 0 };
    const key = keyOf(where);
    s.setItem(key, JSON.stringify(copy));
    const back = parseSave(s.getItem(key));
    const original = JSON.parse(raw) as Record<string, unknown>;
    const same =
      back !== null &&
      Object.keys(original).every((k) => JSON.stringify((back as Record<string, unknown>)[k]) === JSON.stringify(original[k]));
    if (!same) {
      s.removeItem(key);
      return { status: "kept" };
    }
    s.removeItem(LEGACY_KEY);
    return { status: "migrated", where };
  } catch {
    return { status: "kept" };
  }
}
