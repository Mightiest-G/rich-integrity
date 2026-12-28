// Rich Integrity save slots (UI plan v0.8 build handoff, owner decisions Dec 5, 2026).
// One load-only autosave row plus three manual slots. The old single key
// "rich-integrity-v1" is migrated once, and only removed after the copy reads
// back field-for-field identical.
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

function finite(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/**
 * Parse + normalize a stored save. Core fields (version, region, party
 * numbers, watch times) must be present and sane or the row is rejected;
 * optional/older fields are filled with defaults so a save written before
 * a field existed still loads instead of crashing the load screen or
 * applying undefined party/items/flags into the store. A current save
 * round-trips field-for-field (only savedAt/seq stamps are added on write).
 */
export function parseSave(raw: string | null): Save | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Save;
    if (!d || typeof d !== "object" || d.v !== 1) return null;
    if (!REGIONS.includes(d.region) || !d.party || typeof d.party !== "object") return null;
    if (!finite(d.remainingMs) || !finite(d.durationMs) || d.remainingMs < 0 || d.durationMs <= 0) return null;
    const party = {} as Save["party"];
    for (const id of HERO_IDS) {
      const h = d.party[id];
      if (!h || !finite(h.level) || !finite(h.xp) || !finite(h.vigor) || !finite(h.div)) return null;
      party[id] = { level: h.level, xp: h.xp, vigor: h.vigor, div: h.div };
    }
    const strings = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    return {
      ...d,
      party,
      items: {
        potion: finite(d.items?.potion) ? d.items.potion : 0,
        antidote: finite(d.items?.antidote) ? d.items.antidote : 0,
      },
      flags: d.flags && typeof d.flags === "object" ? d.flags : ({} as Flags),
      defeated: strings(d.defeated),
      marks: strings(d.marks),
      dose: d.dose === "full" ? "full" : "trial",
      x: finite(d.x) ? d.x : 0,
      z: finite(d.z) ? d.z : 11,
      yaw: finite(d.yaw) ? d.yaw : 0,
      contrast: d.contrast === true,
    };
  } catch {
    return null;
  }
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
  s?.setItem(AUTO_KEY, JSON.stringify(out));
  return out;
}

/** Manual Save. Only manual slots 1-3 (index 0-2); it can never write the autosave row. */
export function writeSlot(slot: number, save: Save, now = Date.now(), st?: SaveStorage | null): Save {
  if (!isSlot(slot)) throw new Error("manual save must target slot 1-3, never the autosave row");
  const s = storage(st);
  const out = stamp(save, s, now);
  s?.setItem(SLOT_KEYS[slot], JSON.stringify(out));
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
