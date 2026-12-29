import { ENEMY_META, HEROES, SKILLS } from "./data.ts";
import type { Fighter, Flags, HeroId } from "./types.ts";

export function growth(level: number): number {
  return 1 + (level - 1) * 0.085;
}

export function xpToNext(level: number): number {
  return 28 + level * 12;
}

export function heroStats(id: HeroId, level: number, flags: Flags) {
  const b = HEROES[id];
  const g = growth(level);
  let vigorMax = Math.round(b.v * g);
  let divMax = Math.round(b.d * g);
  let atk = Math.round(b.atk * g);
  let def = Math.round(b.def * g);
  let pre = Math.round(b.pre * g);
  let agi = Math.round(b.agi * g);
  if (flags.amulet) vigorMax = Math.round(vigorMax * 1.1);
  if (flags.armor) vigorMax = Math.round(vigorMax * 1.3);
  if (flags.hilt) atk = Math.round(atk * 1.15);
  if (flags.wisdom) pre = Math.round(pre * 1.2);
  if (flags.fungi) divMax = Math.round(divMax * 1.05);
  if (id === "warden" && level >= 15) pre = Math.round(pre * 1.1);
  if (id === "warden" && level >= 45) agi = Math.round(agi * 1.15);
  if (id === "pusher" && level >= 15) atk = Math.round(atk * 1.1);
  if (id === "pusher" && level >= 25) agi = Math.round(agi * 1.1);
  if (id === "pusher" && level >= 45) def = Math.round(def * 1.2);
  if (id === "trippy" && level >= 15) def = Math.round(def * 1.1);
  return { vigorMax, divMax, atk, def, pre, agi };
}

export function spellCost(id: HeroId, level: number, cost: number): number {
  if (id === "warden" && level >= 25) return Math.max(4, Math.round(cost * 0.9));
  return cost;
}

export function enemyBuild(kind: string, level: number, suffix = ""): Fighter {
  const meta = ENEMY_META[kind] ?? ENEMY_META.imp;
  const bias = meta.bias;
  const vigorMax = Math.round((52 + level * 13) * bias);
  return {
    id: `${kind}${suffix}-${level}-${Math.random().toString(36).slice(2, 6)}`,
    name: meta.name,
    kind,
    side: "enemy",
    level,
    vigor: vigorMax,
    vigorMax,
    div: 0,
    divMax: 0,
    atk: Math.round((10 + level * 2.35) * Math.min(bias, 1.7)),
    def: Math.round((8 + level * 1.7) * (meta.boss ? 1.15 : 1)),
    pre: Math.round(28 + level * 1.4) + (meta.pre ?? 0),
    agi: Math.round((meta.boss ? 26 : 34) + level * 0.8) + (meta.agi ?? 0),
    mini: Boolean(meta.mini),
    boss: Boolean(meta.boss),
    cover: false,
    fortify: false,
    reflect: false,
    poison: 0,
    stun: 0,
    confuse: 0,
    burn: 0,
    sunder: 0,
    gauge: 0,
    channel: false,
    buffs: [],
    ignoreDef: false,
    critBonus: 0,
    aura: false,
    unyielding: false,
  };
}

export function heroFighter(
  id: HeroId,
  level: number,
  vigor: number,
  div: number,
  flags: Flags,
  poison = 0,
): Fighter {
  const s = heroStats(id, level, flags);
  const name = HEROES[id].name;
  return {
    id,
    name,
    kind: id,
    side: "party",
    level,
    vigor: Math.max(0, Math.min(s.vigorMax, vigor)),
    vigorMax: s.vigorMax,
    div: Math.max(0, Math.min(s.divMax, div)),
    divMax: s.divMax,
    atk: s.atk,
    def: s.def,
    pre: s.pre,
    agi: s.agi,
    mini: false,
    boss: false,
    cover: false,
    fortify: id === "trippy" && level >= 50,
    reflect: false,
    poison: Math.max(0, Math.floor(poison) || 0),
    stun: 0,
    confuse: 0,
    burn: 0,
    sunder: 0,
    gauge: 0,
    channel: false,
    buffs: [],
    ignoreDef: id === "warden" && level >= 50,
    critBonus: id === "warden" && level >= 35 ? 0.05 : 0,
    aura: id === "trippy" && level >= 25,
    unyielding: id === "trippy" && level >= 45,
  };
}

export function stat(f: Fighter, key: "atk" | "def" | "pre" | "agi"): number {
  let m = 1;
  for (const b of f.buffs) m += b[key];
  if (f.unyielding && f.vigor / f.vigorMax < 0.3) {
    if (key === "def") m += 0.3;
    if (key === "atk") m += 0.2;
  }
  const base = f[key];
  return Math.max(1, Math.round(base * m));
}

export type Hit = { amount: number; miss: boolean; crit: boolean; text: string; dead: boolean };

export function strike(
  attacker: Fighter,
  target: Fighter,
  mult: number,
  shield: { pool: number },
  guardian: Fighter | null,
): Hit {
  if (
    guardian &&
    guardian.fortify &&
    attacker.side === "enemy" &&
    target.side === "party" &&
    (target.kind === "warden" || target.kind === "pusher") &&
    target.id !== guardian.id
  ) {
    guardian.fortify = false;
    return {
      amount: 0,
      miss: false,
      crit: false,
      text: `Trippy Toppy steps in front of ${target.name}.`,
      dead: false,
    };
  }
  if (attacker.confuse > 0 && Math.random() < 0.28) {
    return { amount: 0, miss: true, crit: false, text: `${attacker.name} swings wild.`, dead: false };
  }
  // GDD 3.3: Precision drives hit chance, Agility is turn speed. The old
  // formula used the target's Precision as evasion, so low-precision brutes
  // (Fungal Beast: pre 39 vs Warden 87) missed about half their swings.
  // Attacker precision vs target agility, clamped to 60..97%.
  const pa = stat(attacker, "pre");
  const ag = stat(target, "agi");
  const hitP = Math.max(0.6, Math.min(0.97, 0.8 + 0.3 * ((pa - ag) / (pa + ag))));
  if (Math.random() > hitP) {
    return { amount: 0, miss: true, crit: false, text: `${attacker.name} misses ${target.name}.`, dead: false };
  }
  const crit = Math.random() < 0.06 + attacker.critBonus;
  const ignore = attacker.ignoreDef && Math.random() < 0.2;
  const def = ignore ? 0 : stat(target, "def");
  let mit = def / (def + 70);
  if (target.cover) {
    mit = 1 - (1 - mit) * 0.5;
    target.cover = false;
    if (target.reflect) {
      const back = Math.max(1, Math.round(stat(attacker, "atk") * 0.2));
      attacker.vigor = Math.max(0, attacker.vigor - back);
      target.reflect = false;
    }
  }
  let amount = stat(attacker, "atk") * mult * (1 - mit);
  if (crit) amount *= 1.5;
  if (target.sunder > 0) amount *= 1.18;
  amount = Math.max(1, Math.round(amount * (0.92 + Math.random() * 0.12)));
  if (shield.pool > 0 && target.side === "party") {
    const used = Math.min(shield.pool, amount);
    shield.pool -= used;
    amount -= used;
  }
  target.vigor = Math.max(0, target.vigor - amount);
  const dead = target.vigor <= 0;
  const how = crit ? "critical" : ignore ? "clean" : "hit";
  const text = `${attacker.name} ${how} ${target.name} for ${amount}${dead ? ". Down." : "."}`;
  return { amount, miss: false, crit, text, dead };
}

export function tickBuffs(f: Fighter) {
  f.buffs = f.buffs
    .map((b) => ({ ...b, turns: b.turns - 1 }))
    .filter((b) => b.turns > 0);
  if (f.sunder > 0) f.sunder -= 1;
}

export function knownPassiveNames(hero: HeroId, level: number): string[] {
  return SKILLS.filter((s) => s.passive && s.hero === hero && s.level <= level).map((s) => s.name);
}
