import { assetUrl } from "./assets.ts";

let ctx: AudioContext | null = null;
let bed: OscillatorNode | null = null;
let bedGain: GainNode | null = null;
let filter: BiquadFilterNode | null = null;
let musicMaster: GainNode | null = null;
let ambienceMaster: GainNode | null = null;
let sfxGain: GainNode | null = null;
let desiredBed = "title";

// Music (file tracks, ambience, synth bed) and sound effects mute
// separately and persist across visits (Dec 28 third playtest: one
// session-only mute meant re-muting every load, and no way to keep the
// QTE cue while silencing the music, or the reverse).
export const MUSIC_MUTED_KEY = "ri-music-muted";
export const SFX_MUTED_KEY = "ri-sfx-muted";

export type AudioPrefs = { musicMuted: boolean; sfxMuted: boolean };
type PrefStorage = Pick<Storage, "getItem" | "setItem">;

function prefStorage(st?: PrefStorage | null): PrefStorage | null {
  if (st) return st;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadAudioPrefs(st?: PrefStorage | null): AudioPrefs {
  const s = prefStorage(st);
  try {
    return {
      musicMuted: s?.getItem(MUSIC_MUTED_KEY) === "1",
      sfxMuted: s?.getItem(SFX_MUTED_KEY) === "1",
    };
  } catch {
    return { musicMuted: false, sfxMuted: false };
  }
}

export function saveAudioPrefs(prefs: AudioPrefs, st?: PrefStorage | null): void {
  const s = prefStorage(st);
  try {
    s?.setItem(MUSIC_MUTED_KEY, prefs.musicMuted ? "1" : "0");
    s?.setItem(SFX_MUTED_KEY, prefs.sfxMuted ? "1" : "0");
  } catch {
    /* storage unavailable; the toggles still apply this session */
  }
}

const initialPrefs = loadAudioPrefs();
let musicMuted = initialPrefs.musicMuted;
let sfxMuted = initialPrefs.sfxMuted;

// A failed music/SFX file falls back to synth tones; that used to be
// silent, so a broken asset origin sounded like the game. The store
// registers a listener and announces the stand-in sound once.
const fallbackListeners = new Set<(url: string) => void>();
export function onAudioFallback(cb: (url: string) => void): () => void {
  fallbackListeners.add(cb);
  return () => fallbackListeners.delete(cb);
}
export function noteAudioFallback(url: string): void {
  for (const cb of fallbackListeners) cb(url);
}

const AUDIO_V = 1;

export type BlipKind = "shot" | "slash" | "thud" | "hurt" | "heal" | "ui" | "crack" | "miss";

const TONES: Record<string, { f: number; type: OscillatorType }> = {
  forest: { f: 110, type: "triangle" },
  pond: { f: 246, type: "sine" },
  grass: { f: 164, type: "triangle" },
  castle: { f: 82, type: "sawtooth" },
  combat: { f: 98, type: "square" },
  title: { f: 130, type: "triangle" },
  dead: { f: 73, type: "sine" },
};

/** File music keyed like TONES. `dead` stays on the synth bed. Success is the fanfare sting, not a loop. */
const MUSIC: Record<string, { url: string; loop: boolean } | null> = {
  forest: { url: fileUrl("Mistwood", true), loop: true },
  pond: { url: fileUrl("Pond Shrine", true), loop: true },
  grass: { url: fileUrl("Grasslands", true), loop: true },
  castle: { url: fileUrl("Castle", true), loop: true },
  combat: { url: fileUrl("Spore Imp Battle", true), loop: true },
  title: { url: fileUrl("Rich Integrity Main Theme", true), loop: true },
  dead: null,
  success: { url: fileUrl("Victory Fanfare"), loop: false },
};

/** Looping beds. Short accents (wolf howl) are scheduled, not machine-gun looped. */
const AMBIENCE: Record<string, string[]> = {
  forest: ["Mistwood Fog Drift", "Forest Birds Mistwood"],
  pond: ["Pond Water Ripple"],
  grass: ["Grasslands Birds Dawn"],
  castle: ["Torch Flames Crackle", "Castle Rain Storm", "Lava Flow Rumble", "Dungeon Drip Water"],
};

const AMBIENCE_GAIN: Record<string, number> = {
  "Mistwood Fog Drift": 0.16,
  "Forest Birds Mistwood": 0.11,
  "Pond Water Ripple": 0.18,
  "Grasslands Birds Dawn": 0.14,
  "Torch Flames Crackle": 0.13,
  "Castle Rain Storm": 0.09,
  "Lava Flow Rumble": 0.07,
  "Dungeon Drip Water": 0.06,
};

function fileUrl(name: string, music = false) {
  const path = music ? `/audio/music/${encodeURIComponent(name)}.mp3` : `/audio/${encodeURIComponent(name)}.mp3`;
  return assetUrl(`${path}?v=${AUDIO_V}`);
}

const pending = new Map<string, Promise<AudioBuffer | null>>();
const ready = new Map<string, AudioBuffer>();
const readyBytes = new Map<string, number>();
let readyTotal = 0;
// Decoded music is huge (a 3-minute stereo track is ~60 MB of PCM), so the
// cache is byte-capped LRU: without this every region/combat/title track and
// ambience loop stayed decoded for the whole session.
const READY_CAP_BYTES = 128 * 1024 * 1024;

function bufferBytes(buf: AudioBuffer) {
  return buf.length * buf.numberOfChannels * 4;
}

function evictReady(keepUrl: string) {
  if (readyTotal <= READY_CAP_BYTES) return;
  const protectedUrls = new Set<string>([keepUrl]);
  if (musicVoice) protectedUrls.add(musicVoice.url);
  for (const voice of ambienceVoices) protectedUrls.add(voice.url);
  // Map iteration is insertion order; hits re-insert, so oldest is first.
  for (const url of [...ready.keys()]) {
    if (readyTotal <= READY_CAP_BYTES) break;
    if (protectedUrls.has(url)) continue;
    readyTotal -= readyBytes.get(url) ?? 0;
    readyBytes.delete(url);
    ready.delete(url);
  }
}

// Round 13 decoder watchdog: a stalled fetch or decodeAudioData used
// to pin the pending job forever — music/SFX silently never arrived
// and no fallback was announced. Bound both, retry once, then fall
// back (noteAudioFallback) so synth backup tones take over audibly.
function withTimeout<T>(job: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    job,
    new Promise<T>((_resolve, reject) => {
      window.setTimeout(() => reject(new Error(`${label} stalled`)), ms);
    }),
  ]);
}

function fetchAndDecode(url: string): Promise<AudioBuffer | null> {
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const abortTimer = ctrl ? window.setTimeout(() => ctrl.abort(), 15_000) : 0;
  return fetch(url, ctrl ? { signal: ctrl.signal } : undefined)
    .then((res) => {
      if (!res.ok) throw new Error(String(res.status));
      return withTimeout(res.arrayBuffer(), 15_000, "audio download");
    })
    .then((raw) => {
      if (!ctx) return null;
      return withTimeout(ctx.decodeAudioData(raw.slice(0)), 10_000, "audio decode");
    })
    .finally(() => {
      if (abortTimer) window.clearTimeout(abortTimer);
    });
}

function loadBuffer(url: string): Promise<AudioBuffer | null> {
  const hit = ready.get(url);
  if (hit) {
    ready.delete(url);
    ready.set(url, hit); // LRU touch
    return Promise.resolve(hit);
  }
  let job = pending.get(url);
  if (!job) {
    job = fetchAndDecode(url)
      .catch(() =>
        // one retry: a transient stall must not silence the track for
        // the session; a second failure falls through to the fallback
        new Promise<AudioBuffer | null>((resolve) => {
          window.setTimeout(() => resolve(fetchAndDecode(url)), 500);
        }),
      )
      .then((buf) => {
        if (!buf) return null;
        ready.set(url, buf);
        const bytes = bufferBytes(buf);
        readyBytes.set(url, bytes);
        readyTotal += bytes;
        evictReady(url);
        return buf;
      })
      .catch(() => {
        noteAudioFallback(url);
        return null;
      })
      .finally(() => {
        // Never cache a settled job: a failed fetch/decode used to pin a
        // resolved-null promise forever, so that sound could never retry.
        if (pending.get(url) === job) pending.delete(url);
      });
    pending.set(url, job);
  }
  return job;
}

type Voice = { src: AudioBufferSourceNode; gain: GainNode; url: string };

let musicVoice: Voice | null = null;
let musicGen = 0;
let ambienceVoices: Voice[] = [];
let ambienceKey = "";
let howlTimer = 0;

function fadeOut(voice: Voice, seconds = 0.45) {
  if (!ctx) return;
  const now = ctx.currentTime;
  try {
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setValueAtTime(Math.max(1e-4, voice.gain.gain.value), now);
    voice.gain.gain.linearRampToValueAtTime(1e-4, now + seconds);
    voice.src.stop(now + seconds + 0.02);
  } catch {
    /* already stopped */
  }
}

function playMusicFile(url: string, loop = true) {
  if (!ctx || !musicMaster) return;
  if (musicVoice && musicVoice.url === url) return;
  const gen = ++musicGen;
  const previous = musicVoice;
  musicVoice = null;
  if (previous) fadeOut(previous, 0.5);
  loadBuffer(url).then((buf) => {
    if (!buf || !ctx || !musicMaster || gen !== musicGen) {
      if (gen === musicGen) raiseBed(desiredBed);
      return;
    }
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(1e-4, now);
    gain.gain.linearRampToValueAtTime(loop ? 0.34 : 0.5, now + 0.5);
    gain.connect(musicMaster);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = loop;
    src.connect(gain);
    src.start(now);
    const voice = { src, gain, url };
    musicVoice = voice;
    if (!loop) {
      src.onended = () => {
        if (musicVoice !== voice) return;
        musicVoice = null;
      };
    }
    duckBed();
  });
}

function stopMusicFile() {
  musicGen += 1;
  if (!musicVoice) return;
  fadeOut(musicVoice, 0.4);
  musicVoice = null;
}

function duckBed() {
  if (!ctx || !bedGain || musicMuted) return;
  bedGain.gain.setTargetAtTime(1e-4, ctx.currentTime, 0.25);
}

function raiseBed(kind: string) {
  if (!ctx || !bedGain || musicMuted) return;
  bedGain.gain.setTargetAtTime(kind === "title" ? 0.012 : 0.02, ctx.currentTime, 0.2);
}

function stopAmbience() {
  ambienceKey = "";
  if (howlTimer) {
    window.clearInterval(howlTimer);
    howlTimer = 0;
  }
  for (const voice of ambienceVoices) fadeOut(voice, 0.45);
  ambienceVoices = [];
}

function syncAmbience(kind: string) {
  const names = AMBIENCE[kind] ?? [];
  const key = names.join("|");
  if (key === ambienceKey) return;
  stopAmbience();
  ambienceKey = key;
  if (!names.length || !ctx || !ambienceMaster) return;
  const audio = ctx;
  const master = ambienceMaster;
  for (const name of names) {
    const url = fileUrl(name);
    loadBuffer(url).then((buf) => {
      if (!buf || ambienceKey !== key) return;
      const now = audio.currentTime;
      const gain = audio.createGain();
      const level = AMBIENCE_GAIN[name] ?? 0.1;
      gain.gain.setValueAtTime(1e-4, now);
      gain.gain.linearRampToValueAtTime(level, now + 0.6);
      gain.connect(master);
      const src = audio.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.connect(gain);
      src.start(now);
      ambienceVoices.push({ src, gain, url });
    });
  }
  if (kind === "grass") {
    howlTimer = window.setInterval(() => {
      if (desiredBed === "grass" && !hiddenSuspended && !(typeof document !== "undefined" && document.hidden)) playSfx("Wolf Howl Grasslands", undefined, 0.28); // round 25: howl held hidden
    }, 24000);
  }
}

function applyBed(kind: string) {
  if (!ctx || !bed || !bedGain || !filter) return;
  const tone = TONES[kind] ?? TONES.forest;
  bed.type = tone.type;
  bed.frequency.setTargetAtTime(tone.f, ctx.currentTime, 0.4);
  filter.frequency.setTargetAtTime(kind === "castle" ? 500 : 1400, ctx.currentTime, 0.4);
  const track = MUSIC[kind] ?? null;
  if (track) {
    duckBed();
    playMusicFile(track.url, track.loop);
  } else {
    stopMusicFile();
    raiseBed(kind);
  }
  if (kind === "forest" || kind === "pond" || kind === "grass" || kind === "castle") syncAmbience(kind);
  else stopAmbience();
}

export function unlockAudio() {
  if (!ctx) {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AC();
    bedGain = ctx.createGain();
    bedGain.gain.value = 1e-4;
    filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 900;
    bed = ctx.createOscillator();
    bed.type = "triangle";
    bed.frequency.value = 110;
    bed.connect(filter);
    filter.connect(bedGain);
    bedGain.connect(ctx.destination);
    bed.start();
    musicMaster = ctx.createGain();
    musicMaster.gain.value = musicMuted ? 1e-4 : 1;
    musicMaster.connect(ctx.destination);
    ambienceMaster = ctx.createGain();
    ambienceMaster.gain.value = musicMuted ? 1e-4 : 1;
    ambienceMaster.connect(ctx.destination);
    sfxGain = ctx.createGain();
    sfxGain.gain.value = sfxMuted ? 1e-4 : 0.62;
    sfxGain.connect(ctx.destination);
  }
  if (ctx.state === "suspended" && !hiddenSuspended) void ctx.resume().catch(() => {});
  if (!musicMuted) applyBed(desiredBed);
}

export function setMusicMuted(next: boolean) {
  musicMuted = next;
  saveAudioPrefs({ musicMuted, sfxMuted });
  if (!ctx || !bedGain || !musicMaster || !ambienceMaster) return;
  const t = ctx.currentTime;
  if (next) {
    bedGain.gain.setTargetAtTime(1e-4, t, 0.1);
    musicMaster.gain.setTargetAtTime(1e-4, t, 0.1);
    ambienceMaster.gain.setTargetAtTime(1e-4, t, 0.1);
    return;
  }
  musicMaster.gain.setTargetAtTime(1, t, 0.1);
  ambienceMaster.gain.setTargetAtTime(1, t, 0.1);
  applyBed(desiredBed);
}

export function setSfxMuted(next: boolean) {
  sfxMuted = next;
  saveAudioPrefs({ musicMuted, sfxMuted });
  if (!ctx || !sfxGain) return;
  sfxGain.gain.setTargetAtTime(next ? 1e-4 : 0.62, ctx.currentTime, 0.04);
}

export function isMusicMuted() {
  return musicMuted;
}

export function isSfxMuted() {
  return sfxMuted;
}

// Hidden tab: suspend the whole audio clock so music does not keep playing
// (and QTE cues do not fire) into a tab nobody is watching. Only a resume
// that pairs with our own suspend restarts it.
let hiddenSuspended = false;
export function suspendAudioForHidden() {
  if (!ctx || ctx.state !== "running") return;
  hiddenSuspended = true;
  void ctx.suspend();
}
export function resumeAudioAfterHidden() {
  if (!ctx || !hiddenSuspended) return;
  hiddenSuspended = false;
  if (ctx.state === "suspended") void ctx.resume();
}

export function setBed(kind: string) {
  desiredBed = kind;
  if (!ctx || !bed || !bedGain || !filter || musicMuted) return;
  applyBed(kind);
}

let liveSfx = 0;

export function playSfx(name: string, fallback?: BlipKind, gain = 0.66, rate = 1) {
  // Round 25: scheduling into a hidden-suspended context queued
  // every cue to burst out together on return. Drop, do not queue.
  if (hiddenSuspended || (typeof document !== "undefined" && document.hidden)) return;
  if (sfxMuted) return;
  if (!ctx || !sfxGain) return;
  const url = fileUrl(name);
  const cached = ready.get(url);
  if (cached) {
    spit(cached, gain, rate);
    return;
  }
  const audio = ctx;
  const askedAt = performance.now();
  loadBuffer(url).then((buf) => {
    if (sfxMuted || audio !== ctx) return;
    // Stale SFX: a clip that took >1.2 s to arrive belongs to a moment
    // that has passed (fight over, new region) -- drop it, don't fire late.
    if (performance.now() - askedAt > 1200) return;
    // Real file is primary. The synth blip is a load-failure fallback only —
    // firing it up front double-hits every first-time SFX (blip, then file).
    if (!buf) {
      if (fallback) blip(fallback);
      return;
    }
    spit(buf, gain, rate);
  });
}

function spit(buf: AudioBuffer, gain: number, rate = 1) {
  if (!ctx || !sfxGain || sfxMuted || hiddenSuspended || liveSfx > 12) return; // round 25: late buffer must not queue hidden
  liveSfx += 1;
  const src = ctx.createBufferSource();
  const g = ctx.createGain();
  src.buffer = buf;
  src.playbackRate.value = rate;
  g.gain.value = gain;
  src.connect(g);
  g.connect(sfxGain);
  src.onended = () => {
    liveSfx = Math.max(0, liveSfx - 1);
  };
  src.start();
}

/**
 * Accessible QTE prompt cue: one distinct pitch per digit (1-4 ascending),
 * synthesized so it works even if the SFX files failed to load. The digit
 * is also announced via aria-live in the UI; this is the ears-only channel.
 */
/** Cue pitch per QTE digit: 1-4 ascending (C5 E5 G5 C6), distinct by ear. */
export function qteCueFreq(digit: number): number {
  return [0, 523.25, 659.25, 783.99, 1046.5][digit] ?? 660;
}

export function playQteCue(digit: number) {
  if (hiddenSuspended || (typeof document !== "undefined" && document.hidden)) return; // round 25: cue held, UI re-fires on return
  // The cue rides the SFX channel: muting music keeps the ears-only prompt,
  // muting effects silences it (the aria-live announcement still fires).
  if (!ctx || sfxMuted) return;
  const freq = qteCueFreq(digit);
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  const now = ctx.currentTime;
  o.type = "sine";
  o.frequency.setValueAtTime(freq, now);
  g.gain.setValueAtTime(0.09, now);
  g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
  o.connect(g);
  g.connect(sfxGain ?? ctx.destination);
  o.start(now);
  o.stop(now + 0.24);
}

function blip(kind: BlipKind) {
  if (!ctx || sfxMuted || hiddenSuspended) return; // round 25
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  const now = ctx.currentTime;
  const table: Record<BlipKind, [number, number, OscillatorType]> = {
    shot: [520, 0.07, "square"],
    slash: [340, 0.09, "sawtooth"],
    thud: [120, 0.1, "triangle"],
    hurt: [180, 0.12, "square"],
    heal: [480, 0.14, "sine"],
    ui: [660, 0.04, "sine"],
    crack: [240, 0.16, "triangle"],
    miss: [200, 0.05, "sine"],
  };
  const [f, dur, type] = table[kind];
  o.type = type;
  o.frequency.setValueAtTime(f, now);
  o.frequency.exponentialRampToValueAtTime(Math.max(40, f * 0.45), now + dur);
  g.gain.setValueAtTime(0.05, now);
  g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
  o.connect(g);
  g.connect(sfxGain ?? ctx.destination);
  o.start(now);
  o.stop(now + dur + 0.02);
}
