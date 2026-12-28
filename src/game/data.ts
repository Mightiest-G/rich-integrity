import type { Encounter, Flags, HeroId, RegionId, Spot, TalkLine } from "./types.ts";

export const HEROES: Record<
  HeroId,
  { name: string; short: string; role: string; v: number; d: number; atk: number; pre: number; agi: number; def: number }
> = {
  warden: {
    name: "Warden Campbell",
    short: "Warden",
    role: "Sharpshooter",
    v: 200,
    d: 150,
    atk: 40,
    pre: 65,
    agi: 60,
    def: 30,
  },
  pusher: {
    name: "Pusher S",
    short: "Pusher S",
    role: "Blade",
    v: 250,
    d: 100,
    atk: 65,
    pre: 50,
    agi: 50,
    def: 50,
  },
  trippy: {
    name: "Trippy Toppy",
    short: "Trippy",
    role: "Guardian",
    v: 400,
    d: 200,
    atk: 50,
    pre: 30,
    agi: 30,
    def: 65,
  },
};

export const HERO_ORDER: HeroId[] = ["warden", "pusher", "trippy"];

export type Skill = {
  id: string;
  hero: HeroId;
  name: string;
  level: number;
  cost: number;
  blurb: string;
  passive?: boolean;
};

export const SKILLS: Skill[] = [
  { id: "waltz", hero: "warden", name: "Warden's Water Waltz", level: 3, cost: 18, blurb: "One shot. Two allies gain attack and speed." },
  { id: "dad", hero: "warden", name: "Dad, I Got This!", level: 7, cost: 28, blurb: "Four bullets. Can sunder a lesser foe." },
  { id: "scourge", hero: "warden", name: "Scourge Plague!", level: 12, cost: 30, blurb: "A bomb on every enemy. May confuse." },
  { id: "precision", hero: "warden", name: "Precision Boost", level: 15, cost: 0, blurb: "+10% precision.", passive: true },
  { id: "barrage", hero: "warden", name: "Bullet Barrage", level: 20, cost: 26, blurb: "Six scattered shots." },
  { id: "reload", hero: "warden", name: "Quick Reload", level: 25, cost: 0, blurb: "Spells cost less.", passive: true },
  { id: "pierce", hero: "warden", name: "Piercing Shot", level: 30, cost: 22, blurb: "A shot that runs through three foes." },
  { id: "crit", hero: "warden", name: "Critical Eye", level: 35, cost: 0, blurb: "+5% critical chance.", passive: true },
  { id: "wrath", hero: "warden", name: "Warden's Wrath", level: 40, cost: 36, blurb: "Aim, then a stunning shot." },
  { id: "agile", hero: "warden", name: "Agile Maneuvers", level: 45, cost: 0, blurb: "+15% agility.", passive: true },
  { id: "master", hero: "warden", name: "Master Sharpshooter", level: 50, cost: 0, blurb: "Sometimes ignores defense.", passive: true },
  { id: "half", hero: "pusher", name: "Half n Half", level: 3, cost: 14, blurb: "Slash three. Sometimes the cut splits." },
  { id: "charger", hero: "pusher", name: "Charger", level: 7, cost: 8, blurb: "Fill the sword gauge. A full gauge ends lesser foes." },
  { id: "surge", hero: "pusher", name: "Sheathe Sword Surge", level: 12, cost: 20, blurb: "A wide slash that keeps bleeding." },
  { id: "mastery", hero: "pusher", name: "Sword Mastery", level: 15, cost: 0, blurb: "+10% attack.", passive: true },
  { id: "elemental", hero: "pusher", name: "Elemental Slash", level: 20, cost: 22, blurb: "Burn or freeze." },
  { id: "swift", hero: "pusher", name: "Swift Strikes", level: 25, cost: 0, blurb: "+10% agility.", passive: true },
  { id: "dance", hero: "pusher", name: "Blade Dance", level: 30, cost: 24, blurb: "Cut everyone. Easier criticals." },
  { id: "affinity", hero: "pusher", name: "Elemental Affinity", level: 35, cost: 0, blurb: "Elemental cuts hit harder.", passive: true },
  { id: "fury", hero: "pusher", name: "Unleash Fury", level: 40, cost: 18, blurb: "Two full-gauge swings." },
  { id: "resilient", hero: "pusher", name: "Resilient Fighter", level: 45, cost: 0, blurb: "+20% defense.", passive: true },
  { id: "saint", hero: "pusher", name: "Sword Saint", level: 50, cost: 0, blurb: "A third cut echoes the surge.", passive: true },
  { id: "trouble", hero: "trippy", name: "Trippy Toppy Trouble", level: 3, cost: 12, blurb: "Two punches. Dazes." },
  { id: "tonic", hero: "trippy", name: "Trippy Toppy Tonic", level: 7, cost: 24, blurb: "Heal the party for a large share of vigor." },
  { id: "fortify", hero: "trippy", name: "Trippy Toppy Fortify", level: 12, cost: 14, blurb: "Step in front of the next blow aimed at an ally." },
  { id: "exo", hero: "trippy", name: "Tough Exoskeleton", level: 15, cost: 0, blurb: "+10% defense.", passive: true },
  { id: "ant", hero: "trippy", name: "Ant Strength", level: 20, cost: 14, blurb: "Attack surges for three turns." },
  { id: "aura", hero: "trippy", name: "Healing Aura", level: 25, cost: 0, blurb: "Allies mend a little each turn.", passive: true },
  { id: "pound", hero: "trippy", name: "Ground Pound", level: 30, cost: 20, blurb: "Hit all. Lower their attack." },
  { id: "stance", hero: "trippy", name: "Fortified Stance", level: 35, cost: 0, blurb: "Cover throws damage back.", passive: true },
  { id: "shield", hero: "trippy", name: "Trippy Toppy Shield", level: 40, cost: 26, blurb: "A shared shell absorbs the next blows." },
  { id: "unyielding", hero: "trippy", name: "Unyielding", level: 45, cost: 0, blurb: "Below 30% vigor, harder to hurt and harder hitting.", passive: true },
  { id: "resolve", hero: "trippy", name: "Guardian's Resolve", level: 50, cost: 0, blurb: "Fortify is already up when battle starts.", passive: true },
];

export function skillsFor(hero: HeroId, level: number, passive = false): Skill[] {
  return SKILLS.filter((s) => s.hero === hero && s.level <= level && Boolean(s.passive) === passive);
}

export const ENEMY_META: Record<
  string,
  { name: string; mini?: boolean; boss?: boolean; bias: number; tint: string; agi?: number; pre?: number }
> = {
  // quick and accurate for its size: it acts between Pusher S and Trippy
  // and usually connects, so the first fight is not toothless
  imp: { name: "Spore Imp", bias: 0.86, tint: "#6e3d4a", agi: 14, pre: 10 },
  spore: { name: "Fungal Spore", bias: 0.72, tint: "#5b4a8a" },
  "fungal-beast": { name: "Fungal Beast", mini: true, bias: 2.15, tint: "#3f6b45" },
  frog: { name: "Venom Frog", bias: 1, tint: "#2f6b45" },
  sprite: { name: "Water Sprite", bias: 0.9, tint: "#3a7ea8" },
  wolf: { name: "Field Wolf", bias: 1.05, tint: "#8a7044" },
  "wind-spirit": { name: "Wind Spirit", mini: true, bias: 2.05, tint: "#d7c07a" },
  knight: { name: "Castle Knight", bias: 1.25, tint: "#6a655e" },
  specter: { name: "Lab Specter", bias: 0.95, tint: "#7a68a8" },
  lord: { name: "Apothecary Lord", boss: true, bias: 3.35, tint: "#4a3058" },
  minion: { name: "Dose Wraith", bias: 1.15, tint: "#6d5a88" },
};

export const REGION_META: Record<
  RegionId,
  { name: string; sky: string; fog: string; ground: string; path: string; sun: string; tree: string; accent: string }
> = {
  forest: {
    name: "Mistwood",
    sky: "#102018",
    fog: "#1a3326",
    ground: "#1a2c22",
    path: "#14241c",
    sun: "#d7e2c8",
    tree: "#1d3a2c",
    accent: "#2f8a52",
  },
  pond: {
    name: "Pond Bank",
    sky: "#1a3044",
    fog: "#24445c",
    ground: "#1c3330",
    path: "#16302e",
    sun: "#f0d7b0",
    tree: "#245048",
    accent: "#3a8ec4",
  },
  grass: {
    name: "Yellow Reach",
    sky: "#8fb4d8",
    fog: "#d7c48a",
    ground: "#b8933f",
    path: "#8a6a2c",
    sun: "#fff2cc",
    tree: "#5f7c34",
    accent: "#e2b84a",
  },
  castle: {
    name: "The Lord's Castle",
    sky: "#16141c",
    fog: "#2a2436",
    ground: "#2a2830",
    path: "#1c1a22",
    sun: "#c8c4d8",
    tree: "#3a3648",
    accent: "#8d6ad8",
  },
};

export const ORDER: RegionId[] = ["forest", "pond", "grass", "castle"];

export const ENCOUNTERS: Record<RegionId, Encounter[]> = {
  forest: [
    // three imps (GDD: forest groups of 1-3): two died to the party's first
    // round before ever acting, so the first fight dealt the party 0 damage
    { id: "f-imps", x: 4.4, z: -2, foes: [{ kind: "imp", level: 5 }, { kind: "imp", level: 4 }, { kind: "imp", level: 4 }] },
    { id: "f-spore", x: -4.2, z: -18, foes: [{ kind: "spore", level: 5 }, { kind: "imp", level: 5 }] },
    { id: "f-beast", x: 4.6, z: -24, foes: [{ kind: "fungal-beast", level: 8 }] },
  ],
  pond: [
    { id: "p-frog", x: -7.2, z: -6.5, foes: [{ kind: "frog", level: 10 }] },
    { id: "p-sprite", x: 3.8, z: -18, foes: [{ kind: "sprite", level: 11 }, { kind: "frog", level: 12 }] },
  ],
  grass: [
    { id: "g-wolves", x: -3.5, z: -10, foes: [{ kind: "wolf", level: 14 }, { kind: "wolf", level: 15 }] },
    { id: "g-spirit", x: 3.2, z: -24, foes: [{ kind: "wind-spirit", level: 18 }] },
  ],
  castle: [
    { id: "c-knights", x: -1.6, z: -8, foes: [{ kind: "knight", level: 16 }, { kind: "knight", level: 17 }] },
    { id: "c-specter", x: 1.8, z: -16, foes: [{ kind: "specter", level: 17 }] },
    { id: "c-lord", x: 0, z: -28, foes: [{ kind: "lord", level: 22 }] },
  ],
};

export const SPOTS: Record<RegionId, Spot[]> = {
  forest: [
    { id: "fungus", kind: "fungus", x: -3.2, z: 3, label: "Blue fungi" },
    { id: "chest-f", kind: "chest", x: 3.3, z: -8, label: "Moss chest" },
    { id: "vine", kind: "vine", x: 0, z: -13, label: "Vine wall" },
    { id: "walter", kind: "walter", x: -3.3, z: 12.8, label: "Walter" },
    { id: "esmeralda", kind: "esmeralda", x: 6.15, z: 7.6, label: "Esmeralda" },
  ],
  pond: [
    { id: "fish", kind: "fishing", x: 3.2, z: -4, label: "Fishing shallows" },
    { id: "shrine", kind: "shrine", x: -7.2, z: -13.6, label: "Esmeralda's shrine" },
    { id: "cave", kind: "cave", x: 5.2, z: -22, label: "Hidden cave" },
    { id: "bark", kind: "bark", x: -5, z: -3, label: "Willow bark" },
  ],
  grass: [
    { id: "burn", kind: "grass", x: 3.4, z: -6, label: "Tall grass" },
    { id: "hilt", kind: "hilt", x: 6.2, z: -6.4, label: "Sword hilt" },
    { id: "pillars", kind: "pillar", x: -4.5, z: -18, label: "Singing pillars" },
  ],
  castle: [
    { id: "spikes", kind: "spikes", x: -2.6, z: -4, label: "Spike trap" },
    { id: "vial", kind: "vial", x: 2.4, z: -12, label: "Lab vial" },
    { id: "armor", kind: "armor", x: -2.8, z: -20, label: "Secret armor" },
    { id: "lab", kind: "lab", x: 0, z: -22, label: "Potion lab" },
  ],
};

export const INTRO: TalkLine[] = [
  {
    speaker: "Warden",
    text: "Dad's cough is getting thin. This watch was Selena's. When it empties, the dose won't matter.",
  },
  {
    speaker: "Pusher S",
    text: "I don't owe your father a thing. The road looks interesting. That's why I'm here.",
  },
  {
    speaker: "Warden",
    text: "Trippy walks in front. They don't talk. They don't have to.",
  },
];

export const TALKS: Record<RegionId, TalkLine[]> = {
  forest: INTRO,
  pond: [
    { speaker: "Warden", text: "Walter skipped stones on this bank. He said still water tells the truth." },
    { speaker: "Pusher S", text: "Then ask it where your miracle is, and keep walking." },
  ],
  grass: [
    { speaker: "Pusher S", text: "There's a boyfriend in the city. He thinks this is a job." },
    { speaker: "Warden", text: "It is a job. We finish it, and you go home." },
  ],
  castle: [
    { speaker: "Warden", text: "Storm's on the spires. The only dose is inside, and so is the man who locked it up." },
  ],
};

export const LAB_TALK: TalkLine[] = [
  {
    speaker: "Lab record",
    text: "The Lord brewed the cure from the same plague that hollowed him. He locked every drop. He would rather the world cough than admit he is the last patient.",
  },
  { speaker: "Warden", text: "Then we take it." },
];

export const JOKES: Record<RegionId, string> = {
  forest: "Lost in the woods? My potions could've cured your sense of direction!",
  pond: "Drowned in that pond? My elixirs keep you afloat better than lily pads!",
  grass: "Withered in the fields? My tonics grow stronger than your pathetic grass!",
  castle: "Crushed in my castle? No pill can fix your broken will!",
};

export const EMPTY_FLAGS: Flags = {
  vines: false,
  fungi: false,
  amulet: false,
  burned: false,
  hilt: false,
  wisdom: false,
  armor: false,
  lab: false,
  intro: false,
  pondTalk: false,
  grassTalk: false,
  castleTalk: false,
  grannyCookie: false,
  grannyGift: false,
};

export function objective(region: RegionId, flags: Flags, defeated: string[]): string {
  if (region === "forest") {
    const base = !flags.vines
      ? "The trail dies in vines. Pusher S can cut them."
      : !defeated.includes("f-beast")
        ? "A fungal beast holds the north gate."
        : "North gate is open. The pond is ahead.";
    if (!flags.grannyGift) return `${base} Esmeralda is a short walk east of where you started.`;
    return base;
  }
  if (region === "pond") return "Follow the bank north. The fields wait past the willows.";
  if (region === "grass") {
    if (!defeated.includes("g-spirit")) return "A wind spirit has the castle map.";
    return "Map in hand. The castle road is north.";
  }
  if (!flags.lab) return "The lab explains him. Read it before the throne.";
  if (!defeated.includes("c-lord")) return "The Apothecary Lord is at the end of the hall.";
  return "Deliver the dose.";
}

/** Pond Bank water (GDD 5.2): deep water blocks; the path's shallow ford
 *  (|x| < fordHalf) is the "shallow shortcut". Frog and shrine moved out of
 *  the water onto the bank. */
export const POND = { x: 0, z: -10, r: 6.5, fordHalf: 1.15 };
export function inDeepWater(region: RegionId, x: number, z: number, pad = 0.35): boolean {
  if (region !== "pond") return false;
  if (Math.abs(x - POND.x) < POND.fordHalf) return false;
  return Math.hypot(x - POND.x, z - POND.z) < POND.r - pad;
}

export function blocked(region: RegionId, z: number, flags: Flags, defeated: string[]): string | null {
  if (region === "forest" && !flags.vines && z < -14.2) return "Vines. Pusher S has the blade for this.";
  if (region === "forest" && flags.vines && !defeated.includes("f-beast") && z < -27) return "Something huge is still breathing in the mist.";
  if (region === "grass" && !defeated.includes("g-spirit") && z < -27) return "No map. The spirit still has it.";
  if (region === "castle" && !flags.lab && z < -23.2) return "The lab door is shut. The record is on the stand.";
  return null;
}
