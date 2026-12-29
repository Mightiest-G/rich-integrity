export type HeroId = "warden" | "pusher" | "trippy";
export type RegionId = "forest" | "pond" | "grass" | "castle";
export type Dose = "trial" | "full";

export type Phase =
  | "title"
  | "explore"
  | "talk"
  | "choose"
  | "enemy"
  | "qte"
  | "fieldqte"
  | "pause"
  | "gameover"
  | "success";

export type Buff = {
  id: string;
  turns: number;
  atk: number;
  def: number;
  agi: number;
  pre: number;
};

export type Fighter = {
  id: string;
  name: string;
  kind: string;
  side: "party" | "enemy";
  level: number;
  vigor: number;
  vigorMax: number;
  div: number;
  divMax: number;
  atk: number;
  def: number;
  pre: number;
  agi: number;
  mini: boolean;
  boss: boolean;
  cover: boolean;
  fortify: boolean;
  reflect: boolean;
  poison: number;
  stun: number;
  confuse: number;
  burn: number;
  sunder: number;
  gauge: number;
  channel: boolean;
  buffs: Buff[];
  ignoreDef: boolean;
  critBonus: number;
  aura: boolean;
  unyielding: boolean;
};

export type Flags = {
  vines: boolean;
  fungi: boolean;
  amulet: boolean;
  burned: boolean;
  hilt: boolean;
  wisdom: boolean;
  armor: boolean;
  lab: boolean;
  intro: boolean;
  pondTalk: boolean;
  grassTalk: boolean;
  castleTalk: boolean;
  /** Esmeralda pressed a cookie on the party once. */
  grannyCookie: boolean;
  /** Blue fungi brought back; cookies and the other sweets are given. */
  grannyGift: boolean;
};

export type HeroState = {
  level: number;
  xp: number;
  vigor: number;
  div: number;
  /** Poison turns carried out of battle (round 9): antidote in explore
   *  clears it, and it ticks again in the next fight if left alone. */
  poison?: number;
};

export type Items = { potion: number; antidote: number };

export type TalkLine = { speaker: string; text: string };

export type FloatText = { id: number; text: string; tone: "hurt" | "heal" | "info"; target?: string };

export type Encounter = {
  id: string;
  x: number;
  z: number;
  foes: { kind: string; level: number }[];
};

export type Spot = {
  id: string;
  kind: string;
  x: number;
  z: number;
  label: string;
};
