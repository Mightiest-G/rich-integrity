// Rich Integrity Dec 28 third-playtest fixes:
// keyboard activation of focused buttons, service-worker offline shell,
// enemy/audio stand-in announcement, separate persisted music/SFX mute,
// hidden-tab watch pause/resume, save tamper validation.
// Run: node --experimental-strip-types --test tests/ri/ri-dec28-third.test.mjs
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const G = (f) => path.join(ROOT, "src/game", f);

class MemStorage {
  constructor() {
    this.m = new Map();
  }
  getItem(k) {
    return this.m.has(k) ? this.m.get(k) : null;
  }
  setItem(k, v) {
    this.m.set(k, String(v));
  }
  removeItem(k) {
    this.m.delete(k);
  }
  clear() {
    this.m.clear();
  }
}
const LS = new MemStorage();
Object.defineProperty(globalThis, "localStorage", {
  value: LS,
  configurable: true,
  writable: true,
});
if (typeof globalThis.window === "undefined") globalThis.window = globalThis;
if (typeof globalThis.requestAnimationFrame === "undefined")
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 16);

const gate = await import(G("assetGate.ts"));
const saves = await import(G("saves.ts"));
const controls = await import(G("controls.ts"));
const audio = await import(G("audio.ts"));
const { useGame } = await import(G("store.ts"));
const { EMPTY_FLAGS } = await import(G("data.ts"));
const { heroStats } = await import(G("stats.ts"));
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 3_000_000 });

function code(file) {
  return readFileSync(G(file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.replace(/(^|[^:"'`])\/\/.*$/, "$1"))
    .join("\n");
}

function freshReady() {
  LS.clear();
  useGame.setState({
    phase: "title",
    assetsGate: gate.freshAssetGate(0),
    assetsReady: false,
    assetsRetry: 0,
    assetsError: null,
    audioNotice: null,
    saveMenu: null,
    saveNotices: [],
    autoPaused: false,
    fighters: [],
    queue: [],
    musicMuted: false,
    sfxMuted: false,
  });
  const st = useGame.getState();
  for (const id of gate.CRITICAL_ASSETS) st.reportCriticalLoaded(id, 0);
  assert.equal(useGame.getState().assetsReady, true);
}

const legitSave = () => ({
  v: 1,
  region: "grass",
  party: {
    warden: { level: 9, xp: 12, vigor: 210, div: 80 },
    pusher: { level: 9, xp: 12, vigor: 280, div: 60 },
    trippy: { level: 8, xp: 3, vigor: 430, div: 150 },
  },
  items: { potion: 2, antidote: 3 },
  flags: { ...EMPTY_FLAGS, vines: true, fungi: true, intro: true, pondTalk: true },
  defeated: ["f-imps", "f-spore", "f-beast"],
  marks: ["forest cleared"],
  remainingMs: 654_321,
  durationMs: 1_200_000,
  dose: "trial",
  x: 1.25,
  z: -4.5,
  yaw: 0.75,
  contrast: true,
});

// ======================= keyboard activation =======================

test("keyboard: native activation keys are left to focused controls", () => {
  assert.equal(controls.isNativeActivationKey("Space"), true);
  assert.equal(controls.isNativeActivationKey("Enter"), true);
  assert.equal(controls.isNativeActivationKey("NumpadEnter"), true);
  assert.equal(controls.isNativeActivationKey("KeyE"), false);

  const button = { closest: (sel) => (sel.includes("button") ? {} : null) };
  const canvas = { closest: () => null, tagName: "CANVAS" };
  assert.equal(controls.isActivatableTarget(button), true);
  assert.equal(controls.isActivatableTarget(canvas), false);
  assert.equal(controls.isActivatableTarget(null), false);
  assert.equal(controls.isActivatableTarget({ tagName: "BUTTON" }), true);
  assert.equal(controls.isActivatableTarget({ isContentEditable: true }), true);

  // The global handlers must not preventDefault/blur a focused control.
  const game = code("Game.tsx");
  assert.match(game, /isNativeActivationKey\(e\.code\) && isActivatableTarget\(e\.target\)\) return;/);
  assert.ok(!/\.blur\(\)/.test(game), "Game.tsx never blurs the focused control");
  const input = code("input.ts");
  assert.match(input, /e\.code === "Space" && isActivatableTarget\(e\.target\)/);

  // Dialogue is a real button (native click, exactly once) and the QTE
  // aria-live announcements are intact.
  const ui = code("ui.tsx");
  assert.match(ui, /<button[^>]*data-talk/);
  assert.ok((ui.match(/aria-live="assertive"/g) ?? []).length >= 2, "QTE prompts still announced");
  assert.match(ui, /aria-label=\{`Continue dialogue\./, "dialogue line announced once via label"); // round 9

  // Battle ring segments are focusable and keyboard-operable, Regroup as a hold.
  assert.match(ui, /data-native-activate/);
  assert.match(ui, /tabIndex=\{0\}/);
  assert.match(ui, /holdStart\("key"\)/);
  assert.match(ui, /holdEnd\("key"\)/);

  // Focus is visible.
  const css = readFileSync(path.join(ROOT, "src/styles.css"), "utf8");
  assert.match(css, /button:focus-visible/);
  assert.match(css, /\[data-ring-segment\]:focus-visible path/);
});

// ======================= service worker / offline shell =======================

function loadServiceWorker({ fetchImpl }) {
  const handlers = {};
  const stores = new Map();
  const cacheFor = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      add: async (url) => map.set(String(url), { url: String(url), status: 200 }),
      put: async (req, res) => map.set(typeof req === "string" ? req : req.url, res),
      match: async (req) => map.get(typeof req === "string" ? req : req.url),
    };
  };
  const self = {
    location: { origin: "https://rich-integrity.pages.dev" },
    addEventListener: (name, fn) => {
      handlers[name] = fn;
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const caches = {
    open: async (name) => cacheFor(name),
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (req) => {
      const key = typeof req === "string" ? req : req.url;
      for (const map of stores.values()) if (map.has(key)) return map.get(key);
      // ignoreSearch lookups for the shell document
      for (const map of stores.values()) if (map.has("/")) return map.get("/");
      return undefined;
    },
  };
  const sandbox = { self, caches, fetch: fetchImpl, URL, Promise, console };
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(path.join(ROOT, "public/sw.js"), "utf8"), sandbox);
  return { handlers, stores };
}

test("service worker: install precaches shell + hashed assets; offline navigation serves it", async () => {
  const html = '<html><head><link href="/assets/styles-abc.css"><script src="/assets/index-def.js"></script></head></html>';
  let online = true;
  const { handlers, stores } = loadServiceWorker({
    fetchImpl: async (req) => {
      if (!online) throw new Error("offline");
      const url = typeof req === "string" ? req : req.url;
      return {
        ok: true,
        status: 200,
        type: "basic",
        url,
        clone() {
          return this;
        },
        text: async () => html,
      };
    },
  });

  let installed;
  handlers.install({ waitUntil: (p) => (installed = p) });
  await installed;
  const shell = stores.get("ri-shell-__RI_BUILD__"); // per-build versioned (fourth playtest); stamped in dist
  assert.ok(shell.has("/"), "document precached");
  assert.ok(shell.has("/__grok/manifest.webmanifest"), "manifest precached");
  assert.ok(shell.has("/__grok/icon-512.png"), "icon precached");
  assert.ok(shell.has("/assets/index-def.js"), "hashed bundle precached from the document");
  assert.ok(shell.has("/assets/styles-abc.css"), "hashed stylesheet precached");

  let activated;
  handlers.activate({ waitUntil: (p) => (activated = p) });
  await activated;

  // Offline navigation falls back to the cached shell.
  online = false;
  let navResponse;
  handlers.fetch({
    request: { method: "GET", mode: "navigate", url: "https://rich-integrity.pages.dev/", headers: { get: () => null } },
    respondWith: (p) => (navResponse = p),
  });
  assert.ok(await navResponse, "offline navigation answered from cache");

  // Cache-first asset hit never touches the network.
  let assetResponse;
  handlers.fetch({
    request: {
      method: "GET",
      mode: "cors",
      url: "https://rich-integrity.pages.dev/assets/index-def.js",
      headers: { get: () => null },
    },
    respondWith: (p) => (assetResponse = p),
  });
  assert.ok(await assetResponse, "cached asset served offline");

  // Non-GET requests are never intercepted.
  let intercepted = false;
  handlers.fetch({
    request: { method: "POST", mode: "cors", url: "https://rich-integrity.pages.dev/api", headers: { get: () => null } },
    respondWith: () => (intercepted = true),
  });
  assert.equal(intercepted, false);
});

test("service worker: registered in production only, from the site root", () => {
  assert.ok(existsSync(path.join(ROOT, "public/sw.js")), "public/sw.js ships in the build output");
  const reg = code("serviceWorker.ts");
  assert.match(reg, /import\.meta\.env\.PROD/);
  assert.match(reg, /register\("\/sw\.js", \{ scope: "\/", updateViaCache: "none" \}\)/);
  assert.match(code("Game.tsx"), /registerServiceWorker\(\)/);
});

// ======================= enemy / audio stand-ins =======================

test("gate: first-fight imp model is critical; failure holds Start until stand-ins chosen", () => {
  assert.ok(gate.CRITICAL_ASSETS.includes("imp"));
  const scene = code("scene.tsx");
  assert.match(scene, /\{ id: "imp", url: IMP_URL, label: "Spore Imp" \}/);
  assert.match(scene, /const IMP_URL = "\/models\/squirrel\.glb\?v=3";/);

  LS.clear();
  useGame.setState({
    phase: "title",
    assetsGate: gate.freshAssetGate(0),
    assetsReady: false,
    assetsRetry: 0,
    assetsError: null,
  });
  const st = useGame.getState();
  st.reportCriticalFailed("imp", 0);
  for (const id of gate.CRITICAL_ASSETS) if (id !== "imp") st.reportCriticalLoaded(id, 0);
  assert.equal(useGame.getState().assetsReady, false, "imp failure holds the gate");
  useGame.getState().start("trial");
  assert.equal(useGame.getState().phase, "title");
  useGame.getState().playWithStandIns();
  assert.equal(useGame.getState().assetsReady, true, "explicit stand-ins choice opens it");

  // Non-critical failures announce stand-ins with a Dismiss, not silence.
  const ui = code("ui.tsx");
  assert.match(ui, /stand-ins are shown for them/);
  assert.match(ui, /dismissAssetsError/);
});

test("audio: a failed sound file announces backup tones once, dismissibly", () => {
  freshReady();
  audio.noteAudioFallback("https://example.invalid/track.mp3");
  assert.match(useGame.getState().audioNotice ?? "", /backup tones/);
  useGame.getState().dismissAudioNotice();
  assert.equal(useGame.getState().audioNotice, null);
  // the real failure path reports, it is not a test-only hook
  assert.match(code("audio.ts"), /noteAudioFallback\(url\);/);
  assert.match(code("ui.tsx"), /AudioNoticeBanner/);
});

// ======================= separate persisted mute =======================

test("mute: music and effects toggle separately and persist", () => {
  freshReady();
  const st = useGame.getState();
  st.toggleMusicMute();
  assert.equal(useGame.getState().musicMuted, true);
  assert.equal(useGame.getState().sfxMuted, false, "effects untouched");
  assert.equal(LS.getItem(audio.MUSIC_MUTED_KEY), "1");
  assert.equal(audio.loadAudioPrefs(LS).musicMuted, true, "persisted for the next visit");
  assert.equal(audio.loadAudioPrefs(LS).sfxMuted, false);

  useGame.getState().toggleSfxMute();
  assert.equal(useGame.getState().sfxMuted, true);
  assert.equal(LS.getItem(audio.SFX_MUTED_KEY), "1");
  assert.equal(audio.isMusicMuted(), true);
  assert.equal(audio.isSfxMuted(), true);

  useGame.getState().toggleMusicMute();
  assert.equal(useGame.getState().musicMuted, false);
  assert.equal(useGame.getState().sfxMuted, true, "unmuting music leaves effects muted");
  assert.equal(audio.loadAudioPrefs(LS).musicMuted, false);

  // QTE cue rides the effects channel; both toggles are labelled buttons.
  assert.match(code("audio.ts"), /playQteCue[\s\S]*?if \(!ctx \|\| sfxMuted\) return;/);
  const ui = code("ui.tsx");
  assert.match(ui, />Music</); // round 14 stable toggle label
  assert.match(ui, /Sound effects/); // round 14 stable toggle label
  assert.ok((ui.match(/aria-pressed=\{!(music|sfx)Muted\}/g) ?? []).length >= 4, "title + pause toggles, pressed = on (round 13)");
  // restore for later tests
  useGame.getState().toggleSfxMute();
});

// ======================= hidden tab =======================

test("hidden tab: watch pauses, no timer jump, resume only the auto-pause", () => {
  freshReady();
  useGame.getState().start("trial");
  mock.timers.tick(2000); // intro talk
  useGame.setState({ phase: "explore", remainingMs: 600_000, durationMs: 1_200_000 });
  useGame.getState().tick(1);
  const before = useGame.getState().remainingMs;
  assert.ok(before < 600_000 && before > 598_000);

  useGame.getState().setTabHidden(true);
  let s = useGame.getState();
  assert.equal(s.phase, "pause");
  assert.equal(s.pausedFrom, "explore");
  assert.equal(s.autoPaused, true);
  s.tick(30); // a long hidden stretch must not charge the watch
  assert.equal(useGame.getState().remainingMs, before);

  useGame.getState().setTabHidden(false);
  s = useGame.getState();
  assert.equal(s.phase, "explore", "showing the tab resumes play");
  assert.equal(s.autoPaused, false);
  assert.equal(s.remainingMs, before, "no timer jump on resume");
  s.tick(1);
  assert.ok(useGame.getState().remainingMs < before, "watch runs again after resume");

  // A manual Halt is not auto-resumed by a hide/show cycle.
  useGame.getState().togglePause();
  assert.equal(useGame.getState().phase, "pause");
  useGame.getState().setTabHidden(true);
  useGame.getState().setTabHidden(false);
  assert.equal(useGame.getState().phase, "pause", "manual pause stays halted");
  useGame.getState().togglePause();
  assert.equal(useGame.getState().phase, "explore");

  // QTE hides into pause and returns to the prompt (window restarts on remount).
  useGame.setState({ phase: "qte" });
  useGame.getState().setTabHidden(true);
  assert.equal(useGame.getState().pausedFrom, "qte");
  useGame.getState().setTabHidden(false);
  assert.equal(useGame.getState().phase, "qte");

  // Driver charges nothing for a hidden/paused resume frame (watchDelta,
  // sixth playtest: a visible sub-1fps frame still charges); audio suspends too.
  assert.match(code("scene.tsx"), /watchDelta\(delta, \{ hidden: document\.hidden, wasPaused: wasPaused\.current \}\)/);
  assert.match(code("Game.tsx"), /visibilitychange/);
  assert.match(code("Game.tsx"), /suspendAudioForHidden\(\)/);
  assert.match(code("Game.tsx"), /resumeAudioAfterHidden\(\)/);
});

// ======================= save tamper validation =======================

test("save validation: a legitimate save parses clean, field-for-field", () => {
  const save = legitSave();
  const { save: back, issues } = saves.parseSaveDetailed(JSON.stringify(save));
  assert.deepEqual(issues, []);
  assert.deepEqual(back, save);
});

test("save validation: tampered values are clamped/dropped with issues, never applied raw", () => {
  const bad = legitSave();
  bad.party.warden.level = 999;
  bad.party.warden.vigor = 999_999;
  bad.party.pusher.div = -50;
  bad.party.trippy.xp = 1e9;
  bad.items.potion = -5;
  bad.items.antidote = 10_000;
  bad.remainingMs = 999_999_999;
  bad.durationMs = 999_999_999;
  bad.defeated = ["f-imps", "c-lord", "not-an-encounter", 42];
  bad.marks = ["ok mark", "", "x".repeat(200)];
  bad.flags = { ...bad.flags, vines: "yes", cheat: true };
  bad.x = 500;
  bad.z = -500;
  bad.yaw = 100;
  bad.contrast = "yes";
  const { save, issues } = saves.parseSaveDetailed(JSON.stringify(bad));
  assert.ok(save, "repairable save still loads");
  assert.ok(issues.length >= 8, `issues reported: ${issues.join("; ")}`);
  assert.equal(save.party.warden.level, 50);
  assert.equal(save.party.warden.vigor, heroStats("warden", 50, { ...EMPTY_FLAGS, fungi: true }).vigorMax);
  assert.equal(save.party.pusher.div, 0);
  assert.ok(save.party.trippy.xp <= 5000);
  assert.equal(save.items.potion, 0);
  assert.equal(save.items.antidote, 99);
  assert.equal(save.durationMs, 1_200_000, "watch length forced back to the dose");
  assert.equal(save.remainingMs, 1_200_000, "time left cannot exceed the dose");
  assert.deepEqual(save.defeated, ["f-imps", "c-lord"]);
  assert.deepEqual(save.marks, ["ok mark"]);
  assert.equal(save.flags.vines, undefined, "non-boolean flag dropped (default applies)");
  assert.equal("cheat" in save.flags, false, "unknown flag dropped");
  assert.equal(save.x, 8);
  assert.equal(save.z, -32);
  assert.ok(Math.abs(save.yaw) <= Math.PI);
  assert.equal(save.contrast, false);
});

test("save validation: unreadable core fields reject the row with a reason", () => {
  const cases = [
    ["{not json", /damaged/],
    [JSON.stringify({ ...legitSave(), v: 2 }), /not a Rich Integrity save/],
    [JSON.stringify({ ...legitSave(), region: "moon" }), /region/],
    [JSON.stringify({ ...legitSave(), party: { warden: legitSave().party.warden } }), /unreadable/],
    [
      JSON.stringify({
        ...legitSave(),
        party: { ...legitSave().party, warden: { level: "99", xp: 0, vigor: 1, div: 1 } },
      }),
      /warden/,
    ],
    [JSON.stringify({ ...legitSave(), remainingMs: -1 }), /watch/],
    [JSON.stringify({ ...legitSave(), durationMs: "forever" }), /watch/],
  ];
  for (const [raw, pattern] of cases) {
    const { save, issues } = saves.parseSaveDetailed(raw);
    assert.equal(save, null, raw.slice(0, 60));
    assert.match(issues.join("; "), pattern);
    assert.equal(saves.parseSave(raw), null);
  }
  // An older partial save (fields added later missing) still loads.
  const partial = saves.parseSave(
    JSON.stringify({ v: 1, region: "pond", party: legitSave().party, remainingMs: 5, durationMs: 1_200_000 }),
  );
  assert.ok(partial);
  assert.deepEqual(partial.items, { potion: 0, antidote: 0 });
});

test("save validation: damaged/repaired rows are announced on the save screen and on load", () => {
  freshReady();
  const tampered = legitSave();
  tampered.party.warden.level = 999;
  tampered.items.potion = -3;
  LS.setItem(saves.SLOT_KEYS[0], JSON.stringify(tampered));
  LS.setItem(saves.SLOT_KEYS[1], "{damaged");
  useGame.getState().openSaveLoad("title");
  const notices = useGame.getState().saveNotices.join("\n");
  assert.match(notices, /Slot 1 was repaired/);
  assert.match(notices, /Slot 2 is damaged and cannot be loaded/);
  assert.match(code("ui.tsx"), /role="alert"[\s\S]*?notices\.map/);

  // Loading the repaired row applies clamped values and says so.
  useGame.getState().loadFrom(0);
  const s = useGame.getState();
  assert.equal(s.phase, "explore");
  assert.equal(s.party.warden.level, 50);
  assert.equal(s.items.potion, 0);
  assert.match(s.toast ?? "", /Save repaired/);

  // Loading the damaged row refuses and keeps the announcement up.
  useGame.setState({ phase: "title" });
  useGame.getState().openSaveLoad("title");
  useGame.getState().loadFrom(1);
  assert.equal(useGame.getState().phase, "title");
  assert.match(useGame.getState().saveNotices.join("\n"), /Slot 2 is damaged/);
});
