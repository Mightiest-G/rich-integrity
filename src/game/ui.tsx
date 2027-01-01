import { FlaskConical, Pause, RotateCcw } from "lucide-react";
import { REGROUP_HOLD_MS, RING, RING_KEYS, RING_LABELS, activateRing, type RingId } from "./controls.ts";
import type { Save, SaveWhere } from "./saves.ts";
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ENCOUNTERS, HEROES, HERO_ORDER, JOKES, REGION_META, SPOTS, objective, skillsFor } from "./data.ts";
import { joy, look } from "./input.ts";
import { anchors, recenterOrbit, sim } from "./sim.ts";
import { playQteCue, playSfx } from "./audio.ts";
import { crackStage, formatTime, useGame } from "./store.ts";
import { BUILD_TAG } from "./build.ts";
import { failedCritical } from "./assetGate.ts";
import { heroStats, spellCost, xpToNext } from "./stats.ts";
import type { Dose, HeroId } from "./types.ts";

/** Round 14 focus landmarks: Start/Continue -> explore, Success
 *  Again/Main menu and GameOver Retry (gate closed) all dropped focus
 *  to <body> when the clicked button unmounted or disabled itself.
 *  Land on the first live control of wherever the player now is. */
function focusLandmark(): boolean {
  // Round 19: a nested confirm (overwrite / start-new-run) owns focus;
  // banner-inert rescue used to land on Menu behind the confirm.
  const nested = document.querySelector<HTMLElement>("[data-modal-nested] button:not([disabled])");
  if (nested && !nested.closest("[inert]") && nested.getClientRects().length > 0) {
    nested.focus();
    return true;
  }
  // Round 21: while graphics are lost the only truthful landmark
  // is the banner's Reload (when stalled); entry/talk/QTE controls
  // are disabled and must not swallow the rescue.
  if (useGame.getState().contextLost) {
    const reload = document.querySelector<HTMLElement>("[data-context-reload]:not([disabled])");
    if (reload && !reload.closest("[inert]") && reload.getClientRects().length > 0) {
      reload.focus();
      return true;
    }
    // Round 22: before the stall timer there is no Reload yet —
    // land on the banner itself (tabIndex -1) instead of falling
    // through to a phase control that is held/disabled blind.
    const banner = document.querySelector<HTMLElement>("[data-context-banner]");
    if (banner && !banner.closest("[inert]") && banner.getClientRects().length > 0) {
      banner.focus();
      return true;
    }
  }
  const phase = useGame.getState().phase;
  const byPhase: Record<string, string[]> = {
    title: ["[data-continue]:not([disabled])", '[data-start-dose="trial"]:not([disabled])', "[data-title-heading]", "[data-recenter]:not([disabled])"],
    explore: ["[data-victory]", "[data-menu]", "[data-antidote-explore]", "[data-recenter]"],
    talk: ["[data-talk]:not([disabled])", "[data-recenter]:not([disabled])"],
    choose: ["[data-halt]", "[data-recenter]"],
    enemy: ["[data-recenter]", "[data-halt]"],
    qte: ["[data-qte-answer]:not([disabled])", "[data-recenter]:not([disabled])"],
    fieldqte: ["[data-qte-answer]:not([disabled])"],
    // Round 20: Resume disabled (context lost) left no pause landmark
    // (Menu/Halt are explore/battle-only) — fall to Save in Halted.
    pause: ["[data-autofocus]:not([disabled])", "[data-pause-save]", "[data-menu]", "[data-halt]"],
    gameover: ["[data-retry]:not([disabled])", "[data-main-menu]"],
    success: ["[data-again]:not([disabled])", "[data-main-menu]"],
  };
  for (const sel of byPhase[phase] ?? ["[data-menu]"]) {
    const el = document.querySelector<HTMLElement>(sel);
    // Round 22: several landmarks had no :not([disabled]) filter
    // (success Again, explore Menu/Victory) — focusing a disabled
    // button is a no-op that still reported rescue success.
    if (el && !(el as HTMLButtonElement).disabled && !el.closest("[inert]") && el.getClientRects().length > 0) {
      el.focus();
      return true;
    }
  }
  // Round 24 focus fallback: phase lists can all be disabled/inert
  // (e.g. every explore affordance held while graphics recover, or
  // a phase with no listed landmark) and rescue reported failure,
  // stranding focus on <body>. Last resort: first live, visible,
  // non-inert button outside the banner stack.
  const any = [...document.querySelectorAll<HTMLElement>("button:not([disabled]), [href]")]
    .find((n) => !n.closest("[inert]") && !n.closest("[data-banner]") && n.getClientRects().length > 0);
  if (any) { any.focus(); return true; }
  return false;
}

/** After a banner button unmounts itself (Retry/Dismiss/stand-ins),
 *  hand focus to the phase landmark instead of <body>. */
function restoreFocusSoon() {
  requestAnimationFrame(() => {
    const cur = document.activeElement;
    if (!cur || cur === document.body || !document.contains(cur)) focusLandmark();
  });
}

/** Round 17 banner focus: when a banner goes inert (QTE starts, or
 *  the overwrite confirm opens) while focus sits on its Retry/Dismiss,
 *  inert drops focus to <body> and Tab/SR restart from the top.
 *  Hand focus to the phase landmark (QTE answer / confirm) instead.
 *  Only rescue focus that was inside this banner; never steal. */
function useBannerInertFocus(inert: boolean) {
  const elRef = useRef<HTMLDivElement | null>(null);
  // Round 18: round 17 checked activeElement in an effect AFTER inert
  // was applied — the browser had already blurred the banner button
  // to <body>, so the rescue never fired. Track focus inside the
  // banner as it happens; rescue only if focus was ours. Callback
  // ref: the banner div mounts after this hook's first render (when
  // the notice/error appears), so a mount-only effect found no node.
  const hadFocus = useRef(false);
  const cleanup = useRef<(() => void) | null>(null);
  const setRef = useCallback((el: HTMLDivElement | null) => {
    cleanup.current?.();
    cleanup.current = null;
    elRef.current = el;
    if (!el) {
      // Round 19: banner unmounting while focused (context restored
      // under the Reload button, notice dismissed by state) dropped
      // focus to <body> with no rescue. Hand it to the landmark.
      if (hadFocus.current) {
        hadFocus.current = false;
        requestAnimationFrame(() => {
          const now = document.activeElement;
          if (!now || now === document.body || !document.contains(now)) focusLandmark();
        });
      }
      return;
    }
    const onIn = () => { hadFocus.current = true; };
    const onOut = (e: FocusEvent) => {
      // Round 19: relatedTarget null is the inert blur itself (focus
      // forced to <body>) — clearing hadFocus there defeated the
      // round-18 capture before the effect could rescue. Only a
      // real move to another element clears it.
      if (e.relatedTarget && !el.contains(e.relatedTarget as Node)) hadFocus.current = false;
    };
    el.addEventListener("focusin", onIn);
    el.addEventListener("focusout", onOut);
    cleanup.current = () => {
      el.removeEventListener("focusin", onIn);
      el.removeEventListener("focusout", onOut);
    };
  }, []);
  useEffect(() => {
    if (!inert || !hadFocus.current) return;
    hadFocus.current = false;
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (!now || now === document.body || elRef.current?.contains(now)) focusLandmark();
    });
  }, [inert]);
  return setRef;
}

export function Overlay() {
  const phase = useGame((s) => s.phase);
  const region = useGame((s) => s.region);
  const contrast = useGame((s) => s.contrast);
  const assetsReady = useGame((s) => s.assetsReady);
  const saveMenu = useGame((s) => s.saveMenu);
  const contextLost = useGame((s) => s.contextLost);
  // Round 14: phase transitions and gate open/close must not strand
  // focus on <body> (or on the title heading / game-over dialog shell
  // once a real control is available). Only rescue lost focus; never
  // steal a deliberate one. Save/Load owns focus while it is open.
  useEffect(() => {
    if (saveMenu) return;
    const raf = requestAnimationFrame(() => {
      const cur = document.activeElement as HTMLElement | null;
      const lost =
        !cur || cur === document.body || !document.contains(cur) ||
        cur.hasAttribute("data-title-heading") ||
        (cur.getAttribute("role") === "alertdialog" && cur.tabIndex === -1);
      if (lost) focusLandmark();
    });
    return () => cancelAnimationFrame(raf);
  }, [phase, assetsReady, saveMenu, contextLost]); // round 20: Resume disabling on context loss drops focus to body
  return (
    <div className={`pointer-events-none absolute inset-0 ${contrast ? "contrast" : ""}`} data-region={region}>
      {phase === "title" && <Title />}
      {phase !== "title" && phase !== "success" && phase !== "gameover" && <Hud />}
      {phase === "talk" && <Talk />}
      {(phase === "choose" || phase === "enemy" || phase === "qte") && <Battle />}
      {/* toast + damage numbers sit under the modal overlays */}
      {phase !== "pause" && phase !== "gameover" && phase !== "success" && <Toast />}
      {phase === "explore" && <Victory />}
      {phase === "qte" && <Qte />}
      {phase === "fieldqte" && <FieldQte />}
      {phase === "pause" && <PauseMenu />}
      {phase === "gameover" && <GameOver />}
      {phase === "success" && <Success />}
      {/* Round 18: banners stack in one column instead of a fixed
          fixed offset — a wrapped assets banner overlapped the audio
          banner on narrow screens. */}
      <div className="pointer-events-none absolute top-[max(1rem,env(safe-area-inset-top))] left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[min(92vw,28rem)] -translate-x-1/2 flex-col items-stretch gap-2 overflow-y-auto">
        <ContextLostBanner />
        <AssetsErrorBanner />
        <AudioNoticeBanner />
      </div>
      <SaveLoadGate />
    </div>
  );
}


/** Modal overlay behaviour (round 7): move focus into the dialog on open,
 * trap Tab inside it, restore focus on close. Pair with role="dialog" /
 * aria-modal on the panel; the rest of the overlay is pointer-blocked by
 * the backdrop, and keyboard focus can no longer wander behind it. */
function useModal<T extends HTMLElement>(restoreSelector?: string) {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const prev = document.activeElement as HTMLElement | null;
    const focusables = () => {
      // A nested confirm (overwrite / start-new-run) owns the trap while
      // it is open: Tab must not reach the buttons behind it.
      const nested = el.querySelector<HTMLElement>("[data-modal-nested]");
      const scope = nested ?? el;
      const inDialog = [...scope.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')];
      // Round 14: the assets/audio banners sit above the modal (z-50)
      // and their Retry/Dismiss must stay reachable — include them in
      // the trap cycle instead of letting Tab leak behind the dialog
      // or stranding the banner buttons outside it.
      const inBanners = nested ? [] : [...document.querySelectorAll<HTMLElement>("[data-banner] button:not([disabled])")];
      return [...inDialog, ...inBanners].filter((n) => n.getClientRects().length > 0 && !n.closest("[inert]"));
    };
    const first = el.querySelector<HTMLElement>("[data-autofocus]:not([disabled])") ?? focusables()[0]; // round 19: disabled Resume (context lost) cannot take focus
    (first ?? el).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Tab") return;
      const list = focusables();
      if (!list.length) return;
      const i = list.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? list[list.length - 1] : list[i - 1]) : i === list.length - 1 || i < 0 ? list[0] : list[i + 1];
      e.preventDefault();
      next.focus();
    };
    // Document-level (capture): focus on a banner button is outside
    // the dialog element, so an el-level listener never saw its Tab.
    // An inert dialog (Halted under Save/Load) yields to the top one.
    const onDocKey = (e: KeyboardEvent) => {
      if (el.closest("[inert]")) return;
      onKey(e);
    };
    document.addEventListener("keydown", onDocKey, true);
    return () => {
      document.removeEventListener("keydown", onDocKey, true);
      // Restore only when focus is still ours (inside the dialog or lost
      // to body); never yank it back from wherever the player moved it.
      const cur = document.activeElement;
      if (!(cur === document.body || el.contains(cur))) return;
      // Round 12: prev is often already <body> by the time this effect
      // captured it — Save/Load makes Halted inert in the same commit,
      // which blurs its Save button before SaveLoad mounts, and Resume /
      // Title unmount the control that opened Halted. Prefer the
      // caller's explicit restore target, then prev, then the first
      // live landmark of wherever the player landed (explore Menu,
      // battle Halt, title Continue/Start) instead of <body>.
      const usable = (n: HTMLElement | null | undefined): n is HTMLElement =>
        !!n && n !== document.body && document.contains(n) && !n.closest("[inert]") &&
        !(n as HTMLButtonElement).disabled && n.getClientRects().length > 0;
      const restore = () => {
        const candidates = [
          // Round 22: closing a modal while graphics are lost
          // must land on the banner exit, not a held phase control.
          document.querySelector<HTMLElement>("[data-context-reload]:not([disabled])"),
          document.querySelector<HTMLElement>("[data-context-banner]"),
          restoreSelector ? document.querySelector<HTMLElement>(restoreSelector) : null,
          prev,
          document.querySelector<HTMLElement>("[data-menu]"),
          document.querySelector<HTMLElement>("[data-halt]"),
          document.querySelector<HTMLElement>("[data-qte-answer]"),
          document.querySelector<HTMLElement>("[data-talk]"),
          document.querySelector<HTMLElement>("[data-antidote-explore]"),
          document.querySelector<HTMLElement>("[data-continue]:not([disabled])"),
          document.querySelector<HTMLElement>('[data-start-dose="trial"]:not([disabled])'),
        ];
        const target = candidates.find(usable);
        target?.focus();
        return !!target;
      };
      // Round 13: Save->Back / Resume / Title restore raced the commit
      // that un-inerts (Halted) or mounts (Title/explore) the target —
      // at cleanup it was still inert/absent, so focus fell to <body>.
      // Retry once on the next frame, only if focus is still lost.
      if (!restore()) {
        requestAnimationFrame(() => {
          const cur = document.activeElement;
          if (cur === document.body || !cur || !document.contains(cur)) restore();
        });
      }
    };
    // restoreSelector is fixed per modal mount (SaveLoad's origin).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return ref;
}

/** Round 19: graphics-context loss banner, in the banner stack
 * (round 18 rendered it in Game.tsx at the same top-center spot,
 * covering the assets/audio banners, outside the modal Tab trap,
 * and focusable during QTE/save-confirm). Same inert + focus rules
 * as the other banners; wording is phase-truthful — on the title
 * or after the run there is no watch to pause. */
function ContextLostBanner() {
  const contextLost = useGame((s) => s.contextLost);
  const restoreStalled = useGame((s) => s.restoreStalled);
  const phase = useGame((s) => s.phase);
  const saveConfirm = useGame((s) => s.saveConfirm);
  // Round 21: NOT inert in QTE — the prompt/window are held while
  // lost, so Reload cannot steal a reaction window; it is the exit.
  const bannerInert = saveConfirm !== null;
  const bannerRef = useBannerInertFocus(bannerInert);
  if (!contextLost) return null;
  const inRun = phase !== "title" && phase !== "success" && phase !== "gameover";
  // Round 25 phase-truthful: gameover holds Retry, success holds
  // Again — neither is "starting".
  const heldWhat = phase === "gameover" ? "Retry is held" : phase === "success" ? "Again is held" : "Starting is held";
  return (
    <div
      role="alert"
      aria-live="assertive"
      data-banner
      data-context-banner
      tabIndex={-1}
      ref={bannerRef}
      inert={bannerInert}
      className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-2xl bg-ink/95 px-4 py-3 shadow-[inset_0_0_0_2px_var(--color-danger)]"
    >
      <p id="ri-context-reason" className="min-w-0 flex-1 font-sans text-sm text-paper">
        {restoreStalled
          ? inRun
            ? "Graphics lost and not back. Watch paused, controls held — reload to keep playing. Reloading restarts from your last save."
            : `Graphics lost and not back. ${heldWhat} — reload to keep playing. Reloading restarts from your last save.`
          : inRun
            ? "Graphics lost. Watch paused, controls held while it recovers…"
            : `Graphics lost. ${heldWhat} while it recovers…`}
      </p>
      {restoreStalled && (
        <button
          type="button"
          data-context-reload
          aria-describedby="ri-context-reason"
          className="min-h-11 shrink-0 rounded-full bg-paper px-4 font-sans text-ink"
          onClick={() => window.location.reload()}
        >
          Reload
        </button>
      )}
    </div>
  );
}

/** GLB failures land here (scene sets assetsError) instead of a
 * silent blank world. Retry re-runs the asset loaders (cache cleared) and
 * re-gates Start/timer until they settle. When a critical asset failed,
 * Start stays disabled until the player explicitly chooses stand-ins. */
function AssetsErrorBanner() {
  const error = useGame((s) => s.assetsError);
  const retry = useGame((s) => s.retryAssets);
  const ready = useGame((s) => s.assetsReady);
  const gate = useGame((s) => s.assetsGate);
  const standIns = useGame((s) => s.playWithStandIns);
  const dismiss = useGame((s) => s.dismissAssetsError);
  const phase = useGame((s) => s.phase);
  const saveConfirm = useGame((s) => s.saveConfirm);
  const bannerInert = saveConfirm !== null || phase === "qte" || phase === "fieldqte";
  const bannerRef = useBannerInertFocus(bannerInert);
  if (!error) {
    // Retry during a run re-gates the watch; say so instead of silently pausing it
    if (ready || phase === "title") return null;
    return (
      <div role="status" aria-live="polite" data-banner className="pointer-events-none rounded-2xl bg-ink/95 px-4 py-3 leak-ring">
        <p className="font-sans text-sm text-paper">
          {phase === "success" || phase === "gameover" || phase === "talk"
            ? "Reloading required models…"
            : "Reloading required models… the watch is paused."}
        </p>
      </div>
    );
  }
  const gated = failedCritical(gate).length > 0 && !ready;
  return (
    <div
      role="alert"
      aria-live="assertive"
      data-banner
      // Round 15: behind the overwrite confirm the banner is inert —
      // its buttons leaked past the nested trap by pointer. Round 16:
      // also inert during a QTE, so Retry/Dismiss cannot steal the
      // reaction window (or re-gate models mid-prompt); it returns
      // when the prompt ends.
      ref={bannerRef}
      inert={bannerInert}
      className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-2xl bg-ink/95 px-4 py-3 leak-ring"
    >
      <p className="min-w-0 flex-1 font-sans text-sm text-paper">
        {gated
          ? `A required model could not load, so ${phase === "title" ? "Start" : phase === "gameover" ? "Retry" : phase === "success" ? "Again" : "entry"} is held. Retry, or play with stand-ins. ${error}` // round 25 phase-truthful
          : `Some models could not load, so stand-ins are shown for them. ${error}`}
      </p>
      <button type="button" className="min-h-11 shrink-0 rounded-full bg-paper px-4 font-sans text-ink" onClick={() => { retry(); restoreFocusSoon(); }}>
        Retry
      </button>
      {gated ? (
        <button type="button" className="min-h-11 shrink-0 rounded-full px-4 font-sans text-paper leak-ring" onClick={() => { standIns(); restoreFocusSoon(); }}>
          Play with stand-ins
        </button>
      ) : (
        <button type="button" className="min-h-11 shrink-0 rounded-full px-4 font-sans text-paper leak-ring" onClick={() => { dismiss(); restoreFocusSoon(); }}>
          Dismiss
        </button>
      )}
    </div>
  );
}

/** A music/SFX file failed and synth backup tones took over: say so once,
 *  with a keyboard-reachable Dismiss, instead of failing silently. */
function AudioNoticeBanner() {
  const notice = useGame((s) => s.audioNotice);
  const dismiss = useGame((s) => s.dismissAudioNotice);
  const phase = useGame((s) => s.phase);
  const saveConfirm = useGame((s) => s.saveConfirm);
  const bannerInert = saveConfirm !== null || phase === "qte" || phase === "fieldqte";
  // Round 18: this hook sat AFTER the early return — when a notice
  // first appeared React threw "rendered more hooks" and crashed the
  // overlay. Hooks first, return after.
  const bannerRef = useBannerInertFocus(bannerInert);
  if (!notice) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-banner
      ref={bannerRef}
      inert={bannerInert}
      className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-2xl bg-ink/95 px-4 py-3 leak-ring"
    >
      <p className="min-w-0 flex-1 font-sans text-sm text-paper">{notice}</p>
      <button type="button" className="min-h-11 shrink-0 rounded-full bg-paper px-4 font-sans text-ink" onClick={() => { dismiss(); restoreFocusSoon(); }}>
        Dismiss
      </button>
    </div>
  );
}

// Gamepad presses cannot unlock browser audio (only a key press or a tap can), so the Title
// says so until one has happened. Local state only: nothing in the store.
let soundUnlocked = false;
function SoundHint() {
  const [unlocked, setUnlocked] = useState(soundUnlocked);
  useEffect(() => {
    if (soundUnlocked) return undefined;
    const done = (e: Event) => {
      if (e.type === "keydown" && ["Shift", "Control", "Alt", "Meta", "Escape"].includes((e as KeyboardEvent).key)) return;
      soundUnlocked = true;
      setUnlocked(true);
    };
    window.addEventListener("pointerdown", done);
    window.addEventListener("keydown", done);
    return () => {
      window.removeEventListener("pointerdown", done);
      window.removeEventListener("keydown", done);
    };
  }, []);
  if (unlocked) return null;
  return (
    <p role="status" className="mt-2 font-sans text-xs text-paper/80">
      Press any key or tap for sound
    </p>
  );
}

function Title() {
  const start = useGame((s) => s.start);
  const cont = useGame((s) => s.continueSave);
  const hasSave = useGame((s) => s.hasSave);
  const assetsReady = useGame((s) => s.assetsReady);
  const assetsGate = useGame((s) => s.assetsGate);
  const decoderFallback = useGame((s) => s.decoderFallback);
  const qteExtended = useGame((s) => s.qteExtended);
  const toggleQteExtended = useGame((s) => s.toggleQteExtended);
  const musicMuted = useGame((s) => s.musicMuted);
  const sfxMuted = useGame((s) => s.sfxMuted);
  const toggleMusicMute = useGame((s) => s.toggleMusicMute);
  const toggleSfxMute = useGame((s) => s.toggleSfxMute);
  const contextLost = useGame((s) => s.contextLost); // round 21 entry gate
  const contrastOn = useGame((s) => s.contrast);
  const toggleContrast = useGame((s) => s.toggleContrast);
  const [offline, setOffline] = useState(() => typeof navigator !== "undefined" && !navigator.onLine);
  // Start writes a fresh autosave checkpoint; with a save present that
  // silently replaced the run Continue would load. Confirm first.
  const [confirmDose, setConfirmDose] = useState<Dose | null>(null);
  const requestStart = (dose: Dose) => {
    if (hasSave) setConfirmDose(dose);
    else start(dose);
  };
  // Cancel/Esc/outside-click: hand focus back to the Start button that
  // opened the confirm instead of dropping it to <body> (round 9).
  const closeConfirm = useCallback(() => {
    const dose = confirmDose;
    setConfirmDose(null);
    if (dose) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-start-dose="${dose}"]`)?.focus());
  }, [confirmDose]);
  // Esc closes the Start confirm like Cancel (the global Esc handler only
  // toggles pause, which is a no-op on the title, so the modal stuck open).
  useEffect(() => {
    if (!confirmDose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeConfirm();
      }
      if (e.code === "Tab") {
        // Nested trap: while the confirm is open Tab cycles its two
        // buttons only, never the title buttons behind it.
        const panel = document.querySelector<HTMLElement>("[data-start-confirm]");
        // Banner Retry/Dismiss stay in the cycle (round 14), title
        // buttons behind the confirm do not.
        const list = panel
          ? [...panel.querySelectorAll<HTMLElement>("button:not([disabled])"), ...document.querySelectorAll<HTMLElement>("[data-banner] button:not([disabled])")]
              // Round 20: inert banner buttons (save-confirm/QTE rules)
              // were in the Title trap cycle; focusing inert is a no-op
              // that swallowed Tab. Same filter as useModal.
              .filter((n) => n.getClientRects().length > 0 && !n.closest("[inert]"))
          : [];
        if (!list.length) return;
        const i = list.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        list[e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : i === list.length - 1 || i < 0 ? 0 : i + 1].focus();
      }
    };
    const onDown = (e: PointerEvent) => {
      const panel = document.querySelector<HTMLElement>("[data-start-confirm]");
      if (panel && !panel.contains(e.target as Node)) closeConfirm();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [confirmDose, closeConfirm]);
  // Continue/Start focus (round 12): on first load Start/Continue are
  // disabled behind the asset gate, so focus sat on <body>; returning
  // from Halted -> Title unmounted the focused button the same way.
  // Once the gate opens, land on Continue when a save exists, else
  // Start — but only from <body>, never steal a deliberate focus.
  useEffect(() => {
    if (!assetsReady || confirmDose) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    const target = document.querySelector<HTMLElement>(
      hasSave ? "[data-continue]:not([disabled])" : '[data-start-dose="trial"]:not([disabled])',
    );
    target?.focus();
  }, [assetsReady, hasSave, confirmDose]);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return (
    <div data-no-orbit className="pointer-events-auto flex h-full touch-pan-y flex-col overflow-y-auto bg-gradient-to-t from-ink via-ink/80 to-transparent p-5 pb-10 md:p-16">
      {/* m-auto wrapper: justify-end/center + overflow clipped the top of
          the title on short/narrow screens with no way to scroll to it. */}
      <div className="m-auto w-full min-w-0">
      <p className="font-sans text-xs tracking-[0.28em] text-muted uppercase">Selena's watch</p>
      <h1 data-title-heading tabIndex={-1} className="mt-2 max-w-full font-display text-[clamp(2.25rem,11vw,3rem)] leading-none break-words text-paper outline-none md:max-w-xl md:text-7xl">
        Rich <span className="leak-text">Integrity</span>
      </h1>
      <p className="mt-4 max-w-md font-sans text-base leading-relaxed text-paper/90">
        Walter is dying. The only dose is in the Apothecary Lord's castle. Warden, Pusher S, and Trippy Toppy
        cross four regions before the pill cracks.
      </p>
      <p className="mt-3 max-w-md font-sans text-sm text-muted">
        W forward, A turns left, D turns right, S back. The watch runs during travel and battle. It pauses for talk and the menu.
      </p>
      <div className="pointer-events-auto mt-6 flex flex-wrap gap-3">
        <button type="button" data-start-dose="trial" aria-describedby={contextLost ? "ri-context-reason" : confirmDose ? "ri-start-confirm-reason" : !assetsReady ? "ri-loading-reason" : undefined} disabled={!assetsReady || !!confirmDose || contextLost} className="min-h-12 rounded-full bg-paper px-6 font-sans text-base text-ink disabled:opacity-40" onClick={() => requestStart("trial")}>
          Start
        </button>
        <button type="button" data-start-dose="full" aria-describedby={contextLost ? "ri-context-reason" : confirmDose ? "ri-start-confirm-reason" : !assetsReady ? "ri-loading-reason" : undefined} disabled={!assetsReady || !!confirmDose || contextLost} className="min-h-12 rounded-full px-5 font-sans text-base text-paper leak-ring disabled:opacity-40" onClick={() => requestStart("full")}>
          Full three hundred
        </button>
        {hasSave && (
          <button type="button" data-continue aria-describedby={contextLost ? "ri-context-reason" : confirmDose ? "ri-start-confirm-reason" : !assetsReady ? "ri-loading-reason" : undefined} disabled={!assetsReady || !!confirmDose || contextLost} className="min-h-12 rounded-full px-5 font-sans text-base text-muted disabled:opacity-40" onClick={cont}>
            Continue
          </button>
        )}
        <button
          type="button"
          aria-pressed={qteExtended}
          disabled={!!confirmDose}
          aria-describedby={confirmDose ? "ri-start-confirm-reason" : undefined}
          className="toggle-btn min-h-12 rounded-full px-5 font-sans text-base text-paper leak-ring disabled:opacity-40"
          onClick={toggleQteExtended}
        >
          Longer reaction time
        </button>
        <button
          type="button"
          aria-pressed={!musicMuted}
          disabled={!!confirmDose}
          aria-describedby={confirmDose ? "ri-start-confirm-reason" : undefined}
          className="toggle-btn min-h-12 rounded-full px-5 font-sans text-base text-paper leak-ring disabled:opacity-40"
          onClick={toggleMusicMute}
        >
          Music
        </button>
        <button
          type="button"
          aria-pressed={!sfxMuted}
          disabled={!!confirmDose}
          aria-describedby={confirmDose ? "ri-start-confirm-reason" : undefined}
          className="toggle-btn min-h-12 rounded-full px-5 font-sans text-base text-paper leak-ring disabled:opacity-40"
          onClick={toggleSfxMute}
        >
          Sound effects
        </button>
        <button
          type="button"
          aria-pressed={contrastOn}
          disabled={!!confirmDose}
          aria-describedby={confirmDose ? "ri-start-confirm-reason" : undefined}
          className="toggle-btn min-h-12 rounded-full px-5 font-sans text-base text-paper leak-ring disabled:opacity-40"
          onClick={toggleContrast}
        >
          Contrast
        </button>
      </div>
      {confirmDose && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label="Start a new run?"
          data-start-confirm
          data-modal-nested
          className="pointer-events-auto mt-4 max-w-md rounded-2xl bg-ink/95 px-4 py-3 ring-2 ring-paper"
        >
          <p className="font-display text-xl text-paper">Start a new run?</p>
          <p id="ri-start-confirm-reason" className="font-sans text-sm text-muted">
            Finish this choice first — settings are held. The autosave will be replaced by the new {confirmDose === "full" ? "full three hundred" : "20-minute trial"} run.
            Manual slots stay.
          </p>
          <div className="mt-3 flex gap-2">
            <button type="button" autoFocus data-start-cancel className="min-h-11 rounded-full bg-paper px-4 font-sans text-ink" onClick={closeConfirm}>
              Cancel
            </button>
            <button
              type="button"
              data-start-overwrite
              aria-describedby={contextLost ? "ri-context-reason" : undefined}
              disabled={contextLost}
              className="min-h-11 rounded-full px-4 font-sans text-paper leak-ring"
              onClick={() => {
                const dose = confirmDose;
                setConfirmDose(null);
                start(dose);
              }}
            >
              Start new run
            </button>
          </div>
        </div>
      )}
      {offline && (
        <p role="status" className="mt-3 font-sans text-sm text-paper/90">
          You're offline. Anything already downloaded may still work; reconnect to load the rest.
        </p>
      )}
      {!assetsReady && (
        <p id="ri-loading-reason" role="status" className="mt-3 font-sans text-sm text-paper/90">
          {failedCritical(assetsGate).length > 0
            ? "A required model could not load. Retry above, or choose Play with stand-ins."
            : decoderFallback
              ? "Loading the party and the first foes (uncompressed models, so this can take longer)…"
              : "Loading the party and the first foes…"}
        </p>
      )}
      <p className="mt-3 font-sans text-xs text-muted">Field trial is twenty minutes. The full dose is five hours, as written.</p>
      <SoundHint />
      <p className="mt-2 max-w-md font-sans text-xs text-muted">Drag anywhere, or hold Look, to orbit the party all the way around.</p>
      <p data-build-tag className="mt-2 font-sans text-xs text-muted">build {BUILD_TAG}</p>
      </div>
      <LookStick recenter recenterDisabled={!!confirmDose || contextLost} recenterReasonId={confirmDose ? "ri-start-confirm-reason" : undefined} className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 z-20 origin-top-right" />
    </div>
  );
}

// Own component so the 4 Hz clock update doesn't re-render the whole HUD.
function Clock() {
  const region = useGame((s) => s.region);
  const remaining = useGame((s) => s.remainingMs);
  const duration = useGame((s) => s.durationMs);
  const stage = crackStage(remaining, duration);
  return (
    <div className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 flex flex-col items-end gap-1" data-stage={stage}>
      <div className="capsule" aria-hidden>
        <svg className="cracks" viewBox="0 0 80 32">
          {stage >= 1 && <path d="M40 5 L36 16 L43 18 L33 28" />}
          {stage >= 2 && <path d="M26 8 L31 15 L22 22" />}
          {stage >= 3 && <path d="M54 6 L49 14 L58 21 L50 28" />}
          {stage >= 4 && <path d="M16 16 L24 14 M60 12 L70 18" />}
        </svg>
        <i className="drip" />
      </div>
      <p role="timer" aria-label={`Watch time left ${formatTime(remaining)}`} className="font-display text-xl text-paper [text-shadow:0_1px_3px_rgba(0,0,0,0.75)]">{formatTime(remaining)}</p>
      <p
        data-region-label
        className="rounded-full bg-ink/80 px-2.5 py-0.5 font-sans text-xs tracking-widest text-paper/90 uppercase"
      >
        {REGION_META[region].name}
      </p>
    </div>
  );
}

function Hud() {
  const region = useGame((s) => s.region);
  const flags = useGame((s) => s.flags);
  const defeated = useGame((s) => s.defeated);
  const pause = useGame((s) => s.togglePause);
  const phase = useGame((s) => s.phase);
  const antidote = useGame((s) => s.useAntidote);
  const antidotes = useGame((s) => s.items.antidote);
  const contextLost = useGame((s) => s.contextLost); // round 24 affordance reasons
  const [hint, setHint] = useState<string | null>(null);
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = useGame.getState();
      if (s.contextLost || document.hidden) return; // round 22/25: hint held blind/hidden
      if (s.phase !== "explore") {
        setHint((h) => (h ? null : h));
        return;
      }
      let best: string | null = null;
      let bestD = Infinity;
      for (const spot of SPOTS[s.region]) {
        if (spot.id === "hilt" && !s.flags.burned) continue;
        if (spot.kind === "vine" && s.flags.vines) continue;
        const reach = spot.id === "esmeralda" || spot.id === "walter" ? 3.2 : 2.5;
        const d = Math.hypot(spot.x - sim.x, spot.z - sim.z);
        if (d < reach && d < bestD) {
          best = `E · ${spot.label}`;
          bestD = d;
        }
      }
      // enemies in view: say what's coming (E engages a gate guardian)
      for (const enc of ENCOUNTERS[s.region]) {
        if (s.defeated.includes(enc.id) || (enc.id === "c-lord" && !s.flags.lab)) continue;
        const o = sim.foeOff[enc.id];
        const d = Math.hypot(enc.x + (o?.x ?? 0) - sim.x, enc.z + (o?.z ?? 0) - sim.z);
        if (d < 5 && d < bestD + 2.5) {
          const guard = enc.id === "f-beast" || enc.id === "g-spirit";
          best = guard ? "E · Fight the guardian" : "Enemies ahead · walk in to fight";
          bestD = d - 2.5;
        }
      }
      setHint((h) => (h === best ? h : best));
    }, 150);
    return () => window.clearInterval(id);
  }, []);
  return (
    <>
      <Clock />
      <div className="absolute top-[max(1rem,env(safe-area-inset-top))] left-4 max-w-56">
        {/* backing: white text was unreadable over the yellow fields */}
        <p data-objective className="rounded-2xl bg-ink/75 px-3 py-1.5 font-sans text-sm leading-snug text-paper">{objective(region, flags, defeated)}</p>
        {phase === "explore" && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" data-menu disabled={contextLost} aria-describedby={contextLost ? "ri-context-reason" : undefined} className="pointer-events-auto inline-flex min-h-11 items-center gap-2 rounded-full bg-ink/80 px-3 text-paper leak-ring disabled:opacity-40" onClick={pause}>
              <Pause className="size-4" /> Menu
            </button>
            {/* Round 9: antidote usable in explore, not only battle/pause.
                Poison now carries out of battle on the party. */}
            <button type="button" data-antidote-explore disabled={contextLost || antidotes <= 0} aria-label={antidotes <= 0 ? "Antidote, none left" : undefined} aria-describedby={contextLost ? "ri-context-reason" : undefined} className="pointer-events-auto inline-flex min-h-11 items-center rounded-full bg-ink/80 px-3 font-sans text-sm text-paper leak-ring disabled:opacity-40" onClick={antidote}>
              Antidote {antidotes}
            </button>
          </div>
        )}
      </div>
      <PartyDock />
      {(phase === "explore" || phase === "talk") && (
        <LookStick
          className={
            phase === "talk"
              ? "absolute top-[42%] right-3 z-20"
              : "absolute right-3 bottom-[calc(max(1.25rem,env(safe-area-inset-bottom))+9.5rem)] z-20 md:bottom-[max(1.25rem,env(safe-area-inset-bottom))]"
          }
        />
      )}
      {phase === "explore" && <ExploreControls hint={hint} />}
    </>
  );
}

function PartyDock() {
  const party = useGame((s) => s.party);
  const flags = useGame((s) => s.flags);
  const fighters = useGame((s) => s.fighters);
  const phase = useGame((s) => s.phase);
  const fighting = phase === "choose" || phase === "enemy" || phase === "qte";
  return (
    <div className={fighting ? "absolute top-[calc(8.75rem+env(safe-area-inset-top))] md:top-[calc(7rem+env(safe-area-inset-top))] left-3 flex flex-col gap-1.5 md:gap-2" : "absolute top-[calc(8rem+env(safe-area-inset-top))] left-3 flex flex-col gap-1.5 md:top-auto md:bottom-6 md:gap-2"}>
      {HERO_ORDER.map((id) => {
        const live = fighters.find((f) => f.id === id);
        const base = party[id];
        const stats = heroStats(id, base.level, flags);
        const vigor = live ? live.vigor : base.vigor;
        const div = live ? live.div : base.div;
        const vmax = live ? live.vigorMax : stats.vigorMax;
        const dmax = live ? live.divMax : stats.divMax;
        return (
          <div key={id} className="w-36 rounded-2xl bg-ink/90 px-2 py-1 md:w-52 md:py-1.5">
            <div className="flex items-baseline justify-between">
              <span className="font-sans text-xs text-paper">{HEROES[id].short}</span>
              <span className="font-sans text-xs text-muted">Lv {live?.level ?? base.level}{(live ? live.poison : (base.poison ?? 0)) > 0 ? " · Poisoned" : ""}</span>
            </div>
            <div className="mt-1 flex items-center gap-1" title={`Vigor (HP) ${Math.round(vigor)}/${vmax}`}>
              <span className="w-6 font-sans text-[9px] leading-none text-vigor">HP</span>
              <div className="bar vigor flex-1" role="progressbar" aria-label={`${HEROES[id].short} vigor`} aria-valuemin={0} aria-valuemax={vmax} aria-valuenow={Math.round(vigor)} aria-valuetext={`${Math.round(vigor)} of ${vmax}`}>
                <span style={{ width: `${Math.max(0, Math.min(100, (vigor / vmax) * 100))}%` }} />
              </div>
            </div>
            <div className="mt-1 flex items-center gap-1" title={`Divine (spell points) ${Math.round(div)}/${dmax}`}>
              <span className="w-6 font-sans text-[9px] leading-none text-divine">DIV</span>
              <div className="bar divine flex-1" role="progressbar" aria-label={`${HEROES[id].short} divination`} aria-valuemin={0} aria-valuemax={dmax} aria-valuenow={Math.round(div)} aria-valuetext={`${Math.round(div)} of ${dmax}`}>
                <span style={{ width: `${Math.max(0, Math.min(100, (div / dmax) * 100))}%` }} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ExploreControls({ hint }: { hint: string | null }) {
  const contextLost = useGame((s) => s.contextLost); // round 22 affordance
  const interact = useGame((s) => s.interact);
  const fire = useGame((s) => s.fire);
  // Nub position in React state: joy.x/y are plain module values, so the
  // old transform read them once and the nub never visibly moved.
  const [nub, setNub] = useState({ x: 0, y: 0 });
  const releaseStick = () => {
    joy.x = 0;
    joy.y = 0;
    setNub({ x: 0, y: 0 });
  };
  useEffect(() => releaseStick, []);
  return (
    <>
      {hint && (
        <div className="absolute bottom-44 left-1/2 -translate-x-1/2 rounded-full bg-ink/80 px-4 py-2 font-sans text-sm text-paper">
          {hint}
        </div>
      )}
      <div className="pointer-events-none absolute bottom-[max(1.5rem,calc(env(safe-area-inset-bottom)+0.75rem))] left-3 flex flex-col items-center gap-1 md:hidden">
        <div
          aria-hidden
          data-move-stick
          className="pointer-events-auto stick grid place-items-center"
          onPointerDown={(e) => {
            try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* inactive pointer: drag still tracked by move/up */ }
            setNub(moveStick(e));
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) setNub(moveStick(e));
          }}
          onPointerUp={releaseStick}
          onPointerCancel={releaseStick}
          onLostPointerCapture={releaseStick}
        >
          <span className="nub" style={{ transform: `translate(${nub.x * 28}px, ${-nub.y * 28}px)` }} />
        </div>
        <span className="pointer-events-none font-sans text-[10px] tracking-[0.18em] text-paper/80 uppercase">Move</span>
      </div>
      <div className="pointer-events-auto absolute right-3 bottom-[max(1.5rem,calc(env(safe-area-inset-bottom)+0.75rem))] flex flex-col gap-2 md:hidden">
        <button type="button" data-use disabled={contextLost} aria-describedby={contextLost ? "ri-context-reason" : undefined} className="min-h-12 min-w-16 rounded-full bg-ink/80 px-4 font-sans text-paper leak-ring disabled:opacity-40" onClick={interact}>
          Use
        </button>
        <button type="button" data-fire disabled={contextLost} aria-describedby={contextLost ? "ri-context-reason" : undefined} className="min-h-12 min-w-16 rounded-full bg-ink/80 px-4 font-sans text-paper leak-ring disabled:opacity-40" onClick={fire}>
          Fire
        </button>
      </div>
      <button
        type="button"
        data-recenter
        disabled={contextLost}
        aria-describedby={contextLost ? "ri-context-reason" : undefined}
        aria-label="Recenter camera"
        aria-keyshortcuts="r"
        title="Recenter camera (R)"
        className="pointer-events-auto absolute top-[calc(6.5rem+env(safe-area-inset-top))] right-4 grid size-11 place-items-center rounded-full bg-ink/80 text-paper leak-ring disabled:opacity-40"
        onClick={recenterOrbit}
      >
        <RotateCcw className="size-4" />
      </button>
      <p className="pointer-events-none absolute bottom-6 left-1/2 hidden -translate-x-1/2 rounded-full bg-ink/70 px-3 py-1.5 font-sans text-[13px] text-paper/90 md:block">Drag or Look stick orbits 360 · Wheel zoom · R recenter · E use · F fire</p>
    </>
  );
}

function moveStick(e: ReactPointerEvent<HTMLDivElement>) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const dx = (e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
  const dy = (rect.top + rect.height / 2 - e.clientY) / (rect.height / 2);
  joy.x = Math.max(-1, Math.min(1, dx));
  joy.y = Math.max(-1, Math.min(1, dy));
  return { x: joy.x, y: joy.y };
}

function LookStick({ className, recenter = false, recenterClassName = "", recenterDisabled = false, recenterReasonId }: { className: string; recenter?: boolean; recenterClassName?: string; recenterDisabled?: boolean; recenterReasonId?: string }) {
  const contextLost = useGame((s) => s.contextLost); // round 22: talk/battle recenter was live blind
  const [p, setP] = useState({ x: 0, y: 0 });
  useEffect(() => {
    const release = () => {
      look.x = 0;
      look.y = 0;
      setP({ x: 0, y: 0 });
    };
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("blur", release);
      look.x = 0;
      look.y = 0;
    };
  }, []);
  const set = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const dx = (e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
    const dy = (rect.top + rect.height / 2 - e.clientY) / (rect.height / 2);
    const x = Math.max(-1, Math.min(1, dx));
    const y = Math.max(-1, Math.min(1, dy));
    look.x = x;
    look.y = y;
    setP({ x, y });
  };
  const release = () => {
    look.x = 0;
    look.y = 0;
    setP({ x: 0, y: 0 });
  };
  return (
    <div className={`pointer-events-none flex flex-col items-center gap-1 ${className}`}>
      <div
        aria-hidden
        className="pointer-events-auto stick grid place-items-center"
        onPointerDown={(e) => {
          e.stopPropagation();
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* inactive pointer */ }
          set(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) set(e);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
      >
        <span className="nub" style={{ transform: `translate(${p.x * 28}px, ${-p.y * 28}px)` }} />
      </div>
      <span className="pointer-events-none font-sans text-[10px] tracking-[0.18em] text-paper/80 uppercase">Look</span>
      {recenter && (
        <button
          type="button"
          data-recenter
          aria-label="Recenter camera"
          aria-keyshortcuts="r"
          title="Recenter camera (R)"
          disabled={recenterDisabled || contextLost}
          aria-describedby={contextLost ? "ri-context-reason" : recenterDisabled ? recenterReasonId : undefined} // round 25: confirm-held recenter names its reason
          className={`pointer-events-auto grid size-11 min-h-11 min-w-11 shrink-0 place-items-center rounded-full bg-ink/80 text-paper leak-ring disabled:opacity-40 ${recenterClassName}`}
          onClick={recenterOrbit}
        >
          <RotateCcw className="size-4" />
        </button>
      )}
    </div>
  );
}

function Talk() {
  const talk = useGame((s) => s.talk);
  const index = useGame((s) => s.talkIndex);
  const next = useGame((s) => s.advanceTalk);
  const contextLost = useGame((s) => s.contextLost); // round 21
  const line = talk[index];
  const btnRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    return () => {
      const cur = document.activeElement;
      // Round 24: prev may have disabled/unmounted/inerted during
      // talk — focusing it was a no-op stranding focus on <body>.
      if (prev && prev !== document.body && document.contains(prev) && !(prev as HTMLButtonElement).disabled && !prev.closest("[inert]") && (cur === document.body || !document.contains(cur))) prev.focus();
      else if (cur === document.body || !document.contains(cur)) focusLandmark();
    };
  }, []);
  useEffect(() => {
    // talk identity too: a new conversation starting at index 0 never
    // re-ran the [index] effect, so focus stayed wherever it was.
    // Round 23: while lost the button is disabled, so focusing it was
    // a no-op and on restore focus stayed on the banner — the line
    // was never re-announced. Skip blind, refocus on restore.
    if (contextLost || document.hidden) return; // round 25: + hidden
    btnRef.current?.focus();
  }, [talk, index, contextLost]);
  useEffect(() => {
    // Round 25: a line landing while hidden was never focused or
    // announced; focus (and so announce) it on return.
    const onVis = () => { if (!document.hidden && !useGame.getState().contextLost) btnRef.current?.focus(); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  if (!line) return null;
  return (
    // A real <button>: Enter/Space activate it natively, exactly once. The
    // global key handler steps aside for focused controls (Game.tsx), so
    // there is no double-advance and focus is never blurred away.
    <button
      ref={btnRef}
      type="button"
      data-talk
      disabled={contextLost}
      aria-label={`Continue dialogue.${contextLost ? " Held while graphics recover." : ""} ${line.speaker}: ${line.text}`}
      className="pointer-events-auto absolute inset-x-3 bottom-[max(1.5rem,calc(env(safe-area-inset-bottom)+0.75rem))] cursor-pointer rounded-3xl bg-ink/90 p-4 text-left leak-ring select-none md:inset-x-auto md:right-8 md:bottom-8 md:max-w-lg"
      onClick={next}
    >
      <span className="block font-sans text-xs tracking-widest text-muted uppercase">{line.speaker}</span>
      {/* No live region here: the button label already announces speaker +
          line on focus; a live region inside it said every line twice. */}
      <span className="mt-1 block font-display text-xl leading-snug text-paper">{line.text}</span>
      <span className="mt-2 block font-sans text-xs text-muted">Continue · Space / Enter / E / click</span>
    </button>
  );
}

function Battle() {
  const fighters = useGame((s) => s.fighters);
  const queue = useGame((s) => s.queue);
  const phase = useGame((s) => s.phase);
  const targetId = useGame((s) => s.targetId);
  const pick = useGame((s) => s.pickTarget);
  const spellOpen = useGame((s) => s.spellOpen);
  const log = useGame((s) => s.log);
  const chain = useGame((s) => s.chain);
  const me = fighters.find((f) => f.id === queue[0]);
  const foes = fighters.filter((f) => f.side === "enemy");
  return (
    <>
      {/* turn order: top centre, under the objective line */}
      <div data-turn-order className="absolute inset-x-3 top-[calc(env(safe-area-inset-top)+6.75rem)] flex flex-nowrap gap-1 overflow-x-auto [scrollbar-width:none] md:inset-x-auto md:top-[calc(env(safe-area-inset-top)+1rem)] md:left-1/2 md:max-w-[40vw] md:-translate-x-1/2 md:flex-wrap md:justify-center md:overflow-visible">
        {queue.map((id) => {
          const f = fighters.find((x) => x.id === id);
          if (!f || f.vigor <= 0) return null;
          return (
            <span key={id} className={`shrink-0 rounded-full px-1.5 py-0.5 font-sans text-[11px] md:px-2 md:py-1 md:text-xs ${id === queue[0] ? "bg-paper text-ink" : "bg-ink/70 text-paper"}`}>
              {f.name.split(" ")[0].slice(0, 7)}
            </span>
          );
        })}
        {chain > 0 && <span className="rounded-full px-2 py-1 font-sans text-xs leak-text">chain {chain}</span>}
      </div>
      {/* targets: right column under the timer */}
      <div className="absolute top-[calc(env(safe-area-inset-top)+8.75rem)] right-3 flex flex-col items-end gap-2 md:top-[calc(env(safe-area-inset-top)+6.5rem)]">
        {foes.map((f) => (
          <button
            key={f.id}
            type="button"
            disabled={phase !== "choose" || f.vigor <= 0}
            aria-pressed={targetId === f.id}
            aria-label={f.vigor <= 0 ? `${f.name}, down` : phase !== "choose" ? `${f.name}, vigor ${Math.round(f.vigor)} of ${f.vigorMax}. Targets change on your turn.` : targetId === f.id ? `${f.name}, current target, vigor ${Math.round(f.vigor)} of ${f.vigorMax}` : `Target ${f.name}, vigor ${Math.round(f.vigor)} of ${f.vigorMax}`}
            onClick={() => pick(f.id)}
            className={`pointer-events-auto min-h-11 rounded-2xl bg-ink/90 px-3 text-left ${targetId === f.id ? "ring-4 ring-paper outline-2 outline-offset-2 outline-ink" : "ring-1 ring-paper/40"}`}
          >
            <span className="block font-sans text-xs text-paper">{targetId === f.id && f.vigor > 0 ? "TARGET · " : ""}{f.name}{f.vigor <= 0 ? " · down" : ""} · {Math.round(f.vigor)}/{f.vigorMax}</span>
            <span className="bar vigor mt-1 block w-24" role="progressbar" aria-hidden="true">
              <span style={{ width: `${(f.vigor / f.vigorMax) * 100}%` }} />
            </span>
          </button>
        ))}
      </div>
      <div className="absolute inset-x-0 bottom-0 flex flex-col gap-2 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:left-60">
      <div className="rounded-2xl bg-ink/75 px-3 py-2">
        {log.slice(-3).map((line, i, arr) => (
          <p key={`${i}-${line}`} role={i === arr.length - 1 ? "status" : undefined} className="font-sans text-sm text-paper/90">{line}</p>
        ))}
      </div>
      {phase === "choose" && me?.side === "party" && !spellOpen && <Actions />}
      {phase === "choose" && spellOpen && me && <Spells hero={me.kind as HeroId} level={me.level} div={me.div} />}
      {/* Round 25 phase-truthful: every battle phase says whose
          turn it is — choose with an enemy/dead head and enemy
          with a party head used to say nothing at all. */}
      {phase === "enemy" && <p className="font-sans text-sm text-muted">{me?.side === "party" ? `${me.name.split(" ")[0]} is up next.` : "Their turn."}</p>}
      {phase === "choose" && me?.side !== "party" && <p className="font-sans text-sm text-muted">Their turn.</p>}
      {phase === "choose" && spellOpen && me?.side === "party" && <p className="font-sans text-sm text-muted">{me.name.split(" ")[0]} — pick a spell, or Back.</p>}
      {phase === "qte" && <p className="font-sans text-sm text-muted">Chain prompt — answer the digit.</p>}
      </div>
      <LookStick recenter className="absolute top-[46%] right-3 z-20" />
    </>
  );
}

// Battle ring (UI plan v0.8): five segments, clockwise from the top. Dose and Halt
// are separate on-screen buttons OFF the ring. Regroup only fires after a 0.5 s hold.
const RING_R = 100;
const RING_HUB = 36;
function wedge(i: number) {
  const a0 = ((i * 72 - 36) * Math.PI) / 180;
  const a1 = ((i * 72 + 36) * Math.PI) / 180;
  const p = (r: number, a: number) => `${(Math.sin(a) * r).toFixed(2)} ${(-Math.cos(a) * r).toFixed(2)}`;
  return `M ${p(RING_HUB, a0)} L ${p(RING_R, a0)} A ${RING_R} ${RING_R} 0 0 1 ${p(RING_R, a1)} L ${p(RING_HUB, a1)} A ${RING_HUB} ${RING_HUB} 0 0 0 ${p(RING_HUB, a0)} Z`;
}
function labelAt(i: number, r = 68) {
  const a = (i * 72 * Math.PI) / 180;
  return { x: Math.sin(a) * r, y: -Math.cos(a) * r };
}

function Actions() {
  const store = useGame;
  const pause = useGame((s) => s.togglePause);
  const dose = useGame((s) => s.usePotion);
  const antidote = useGame((s) => s.useAntidote);
  const potions = useGame((s) => s.items.potion);
  const antidotes = useGame((s) => s.items.antidote);
  const focus = useGame((s) => s.ringFocus);
  const holding = useGame((s) => s.regroupHold);
  const setFocus = useGame((s) => s.setRingFocus);
  const holdStart = useGame((s) => s.holdRegroupStart);
  const holdEnd = useGame((s) => s.holdRegroupEnd);
  const me = useGame((s) => s.fighters.find((f) => f.id === s.queue[0]));
  const hold = (id: RingId, i: number) =>
    id === "regroup"
      ? {
          onPointerDown: (e: ReactPointerEvent<SVGGElement>) => {
            e.preventDefault();
            setFocus(4);
            holdStart("touch");
          },
          onPointerUp: () => holdEnd("touch"),
          onPointerLeave: () => holdEnd("touch"),
          onPointerCancel: () => holdEnd("touch"),
          // Keyboard hold mirrors the pointer hold: keydown starts the
          // 0.5 s Regroup hold, keyup releases it.
          onKeyDown: (e: React.KeyboardEvent<SVGGElement>) => {
            if ((e.code === "Space" || e.code === "Enter") && !e.repeat) {
              e.preventDefault();
              setFocus(4);
              holdStart("key");
            }
          },
          onKeyUp: (e: React.KeyboardEvent<SVGGElement>) => {
            if (e.code === "Space" || e.code === "Enter") holdEnd("key");
          },
        }
      : {
          onClick: () => activateRing(id, store.getState()),
          onKeyDown: (e: React.KeyboardEvent<SVGGElement>) => {
            if (e.code === "Space" || e.code === "Enter") {
              e.preventDefault();
              setFocus(i);
              activateRing(id, store.getState());
            }
          },
        };
  const side = "pointer-events-auto inline-flex min-h-12 w-full flex-col items-center justify-center rounded-full px-4 font-sans text-sm";
  return (
    <div className="flex items-end justify-center gap-3 md:items-center md:gap-6" data-battle-actions>
      <div data-ring className="pointer-events-auto relative size-[min(64vw,15rem)] shrink-0 select-none md:size-72">
        <svg viewBox="-104 -104 208 208" className="size-full touch-none" role="group" aria-label="Battle actions">
          {RING.map((id, i) => {
            const at = labelAt(i);
            const on = focus === i;
            return (
              <g
                key={id}
                data-ring-segment={id}
                data-native-activate
                role="button"
                tabIndex={0}
                aria-label={id === "regroup" ? "Regroup (hold 0.5 seconds)" : RING_LABELS[id]}
                className="cursor-pointer"
                onFocus={() => setFocus(i)}
                {...hold(id, i)}
              >
                <path d={wedge(i)} className={on ? "fill-paper stroke-ink" : "fill-ink/85 stroke-paper/50"} strokeWidth={1.5} />
                <text x={at.x} y={at.y - 2} textAnchor="middle" className={`font-sans text-[11px] ${on ? "fill-ink" : "fill-paper"}`}>
                  {RING_LABELS[id]}
                </text>
                <text x={at.x} y={at.y + 12} textAnchor="middle" className={`hidden font-sans text-[9px] md:inline ${on ? "fill-ink/70" : "fill-muted"}`}>
                  {RING_KEYS[id]}
                </text>
                {id === "regroup" && (
                  <text x={at.x} y={at.y + 22} textAnchor="middle" className={`font-sans text-[8px] ${on ? "fill-ink/70" : "fill-muted"}`} data-hold-cue>
                    hold 0.5 s
                  </text>
                )}
                {id === "regroup" && holding && (
                  <circle cx={at.x} cy={at.y + 4} r={22} fill="none" className="stroke-paper" strokeWidth={3} strokeDasharray="138.2" strokeDashoffset="138.2" data-hold-ring>
                    <animate attributeName="stroke-dashoffset" from="138.2" to="0" dur={`${REGROUP_HOLD_MS / 1000}s`} fill="freeze" />
                  </circle>
                )}
              </g>
            );
          })}
          <circle r={RING_HUB - 4} className="fill-ink stroke-paper/40" strokeWidth={1} />
          <text y={2} textAnchor="middle" className="fill-paper font-display text-[12px]">{me?.name.split(" ")[0] ?? ""}</text>
          <text y={14} textAnchor="middle" className="fill-muted font-sans text-[7px]">acts</text>
        </svg>
      </div>
      <div className="flex w-36 flex-col gap-2 md:w-56">
        <button type="button" data-dose disabled={potions <= 0} aria-label={potions <= 0 ? "Dose, no potions left" : undefined} className={`${side} bg-paper text-ink disabled:opacity-40`} onClick={dose}>
          <span className="inline-flex items-center gap-2"><FlaskConical className="size-4" /> Dose {potions}</span>
          <span className="text-[11px] text-ink/70"><span className="hidden md:inline">Q · </span>Y on pad</span>
        </button>
        <button type="button" data-antidote disabled={antidotes <= 0} aria-label={antidotes <= 0 ? "Antidote, none left" : undefined} className={`${side} text-paper leak-ring disabled:opacity-40`} onClick={antidote}>
          <span>Antidote {antidotes}</span>
          <span className="text-[11px] text-muted">clears poison</span>
        </button>
        <button type="button" data-halt className={`${side} text-paper leak-ring`} onClick={pause}>
          <span>Halt</span>
          <span className="text-[11px] text-muted">Esc / Start also pause</span>
        </button>
      </div>
    </div>
  );
}

function Spells({ hero, level, div }: { hero: HeroId; level: number; div: number }) {
  const cast = useGame((s) => s.cast);
  const close = useGame((s) => s.closeSpells);
  const padFocus = useGame((s) => s.spellFocus);
  const list = skillsFor(hero, level, false);
  return (
    <div className="pointer-events-auto grid max-h-48 grid-cols-1 gap-2 overflow-y-auto">
      {list.map((sk, i) => {
        const cost = spellCost(hero, level, sk.cost); // Quick Reload discount: button must match cast()
        return (
        <button key={sk.id} type="button" data-spell={sk.id} data-pad-focus={padFocus === i ? "true" : undefined} aria-current={padFocus === i ? "true" : undefined} aria-label={div < cost ? `${sk.name}, needs ${cost} divination, you have ${Math.floor(div)}` : undefined} disabled={div < cost} className={`min-h-12 rounded-2xl bg-paper px-3 text-left text-ink disabled:opacity-40 ${padFocus === i ? "outline-2 outline-offset-2 outline-paper" : ""}`} onClick={() => cast(sk.id)}>
          <span className="font-sans text-sm">{i < 4 ? `${i + 1} · ` : ""}{sk.name}</span>
          <span className="ml-2 font-sans text-xs text-ink/70">{cost} div{cost !== sk.cost ? ` (was ${sk.cost})` : ""} · {sk.blurb}</span>
        </button>
        );
      })}
      {list.length === 0 && <p className="font-sans text-sm text-muted">No spells yet.</p>}
      <button type="button" className="min-h-11 font-sans text-sm text-paper" onClick={close}>Back</button>
    </div>
  );
}

/** Round 26: one tab-visibility hook for every announcer that must
 *  not speak into a hidden tab (QTE alert, victory, toast). */
function useTabVisible() {
  const [tabVisible, setTabVisible] = useState(() => typeof document === "undefined" || !document.hidden);
  useEffect(() => {
    const onVis = () => setTabVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  return tabVisible;
}

/** Start the reaction window only once the prompt has actually painted
 *  (two rAFs after layout); under heavy lag the old 800 ms timer expired
 *  before the prompt was ever drawn. */
function useQteShown() {
  const seq = useGame((s) => s.qteSeq);
  const shown = useGame((s) => s.qteShown);
  const digit = useGame((s) => s.qteDigit);
  const contextLost = useGame((s) => s.contextLost); // round 22: re-fire shown on restore
  const saveMenu = useGame((s) => s.saveMenu);
  // Ears-only channel: a distinct pitch per digit, once per prompt.
  // Round 23: the cue fired on seq alone — a prompt mounting (or a
  // field step advancing) while graphics were lost / Save-Load was
  // open played its pitch blind and never replayed on restore, so
  // an ears-only player got a window with no digit. Hold the cue
  // until the prompt is actually answerable, then play it once.
  const cuedSeq = useRef(-1);
  const tabVisible = useTabVisible();
  useEffect(() => {
    // Round 25: a prompt mounting in a hidden tab played its pitch
    // unseen and consumed the cue; hold until visible, then play.
    if (contextLost || saveMenu || !tabVisible || cuedSeq.current === seq) return;
    cuedSeq.current = seq;
    playQteCue(digit);
  }, [seq, digit, contextLost, saveMenu, tabVisible]);
  useLayoutEffect(() => {
    let a = 0;
    let b = 0;
    let done = false;
    const fire = () => {
      if (done) return;
      done = true;
      shown(seq);
    };
    a = requestAnimationFrame(() => {
      b = requestAnimationFrame(fire);
    });
    // Fallback: rAF never fires in an occluded tab, so the window
    // would never start and the prompt would hang forever. Round
    // 25: in a truly hidden tab that fallback started the window
    // unseen — re-arm until visible instead of firing blind.
    const fireVisible = () => { if (document.hidden) { t = window.setTimeout(fireVisible, 300); return; } fire(); };
    let t = window.setTimeout(fireVisible, 300);
    return () => {
      cancelAnimationFrame(a);
      cancelAnimationFrame(b);
      window.clearTimeout(t);
    };
    // Round 26: saveMenu/tabVisible were missing — a prompt mounting
    // behind Save/Load fired shown() once (held in the store, done
    // latched) and nothing re-fired it on close, so the window never
    // started and the chain fallback failed it unseen ~15s later
    // (field QTE hung forever: it has no fallback). Re-fire on
    // close/return; the store's one-window guard makes it a no-op
    // when the window is already running.
  }, [seq, shown, contextLost, saveMenu, tabVisible]);
  // Round 26: the alert node itself must not mount blind (below).
  return tabVisible && !contextLost && !saveMenu;
}

function Qte() {
  const digit = useGame((s) => s.qteDigit);
  const seq = useGame((s) => s.qteSeq);
  const answer = useGame((s) => s.answerQte);
  const contextLost = useGame((s) => s.contextLost); // round 21
  const saveMenu = useGame((s) => s.saveMenu);
  const announce = useQteShown();
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-28 flex justify-center">
      <div className="pointer-events-auto rounded-2xl bg-ink/70 px-4 py-3 text-center">
        <p className="font-sans text-xs tracking-widest text-muted uppercase">Chain</p>
        <p className="font-display text-5xl text-paper" aria-hidden>
          {digit}
        </p>
        {/* key by seq: a repeated digit is identical alert text, which
            screen readers do not re-announce without a remount.
            Round 26: gated like the toast announcer — mounting hidden/
            lost/behind Save spoke to nobody and never repeated, while
            the cue+window correctly held. Remounts on return. */}
        {announce && <p key={`${seq}-announce`} role="alert" aria-live="assertive" className="sr-only">
          Chain prompt: press {digit}
        </p>}
        <div className="mt-3 grid grid-cols-4 gap-2">
          {[1, 2, 3, 4].map((n) => (
            <button key={n} type="button" data-qte-answer disabled={contextLost || !!saveMenu} aria-label={`Answer ${n}${contextLost ? ", held while graphics recover" : saveMenu ? ", held while Save/Load is open" : ""}`} className="min-h-12 w-12 rounded-full bg-paper font-display text-xl text-ink disabled:opacity-40" onClick={() => answer(n)}>
              {n}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function FieldQte() {
  const field = useGame((s) => s.field);
  const seq = useGame((s) => s.qteSeq);
  const answer = useGame((s) => s.answerQte);
  const contextLost = useGame((s) => s.contextLost); // round 21
  const saveMenu = useGame((s) => s.saveMenu);
  const announce = useQteShown();
  if (!field) return null;
  const title = field.id === "fish" ? "Hook" : field.id === "pillars" ? "Pillar" : "Dodge";
  return (
    <div className="pointer-events-auto absolute inset-0 grid place-items-center bg-ink/45">
      <div className="text-center">
        <p className="font-sans text-xs tracking-widest text-muted uppercase">{title} {field.step + 1}/{field.steps}</p>
        <p className="font-display text-7xl text-paper" aria-hidden>
          {field.digit}
        </p>
        {announce && <p key={`${seq}-announce`} role="alert" aria-live="assertive" className="sr-only">
          {title} prompt {field.step + 1} of {field.steps}: press {field.digit}
        </p>}
        <div className="mt-3 grid grid-cols-4 gap-2">
          {[1, 2, 3, 4].map((n) => (
            <button key={n} type="button" data-qte-answer disabled={contextLost || !!saveMenu} aria-label={`Answer ${n}${contextLost ? ", held while graphics recover" : saveMenu ? ", held while Save/Load is open" : ""}`} className="min-h-12 w-12 rounded-full bg-paper font-display text-xl text-ink disabled:opacity-40" onClick={() => answer(n)}>
              {n}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function PauseMenu() {
  const party = useGame((s) => s.party);
  const fighters = useGame((s) => s.fighters);
  const toast = useGame((s) => s.toast);
  const flags = useGame((s) => s.flags);
  const items = useGame((s) => s.items);
  const marks = useGame((s) => s.marks);
  const resume = useGame((s) => s.togglePause);
  const save = useGame((s) => s.openSaveLoad);
  const title = useGame((s) => s.toTitle);
  const contrast = useGame((s) => s.toggleContrast);
  const toggleMusicMute = useGame((s) => s.toggleMusicMute);
  const toggleSfxMute = useGame((s) => s.toggleSfxMute);
  const musicMuted = useGame((s) => s.musicMuted);
  const sfxMuted = useGame((s) => s.sfxMuted);
  const potion = useGame((s) => s.usePotion);
  const hi = useGame((s) => s.contrast);
  const qteExtended = useGame((s) => s.qteExtended);
  const toggleQteExtended = useGame((s) => s.toggleQteExtended);
  const antidote = useGame((s) => s.useAntidote);
  const saveOpen = useGame((s) => s.saveMenu !== null);
  const contextLost = useGame((s) => s.contextLost);
  const modalRef = useModal<HTMLDivElement>("[data-menu], [data-halt]");
  return (
    // Save/Load opens over Halted: Halted goes inert so pointer, Tab and
    // screen readers only see the top dialog (round 9).
    <div inert={saveOpen} aria-hidden={saveOpen || undefined} className="pointer-events-auto absolute inset-0 grid place-items-center bg-ink/80 p-4" onClick={(e) => { if (e.target === e.currentTarget) resume(); }}>
      <div ref={modalRef} role="dialog" aria-modal="true" aria-label="Halted menu" tabIndex={-1} className="max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-3xl bg-ink p-5 leak-ring">
        <h2 className="font-display text-3xl text-paper">Halted</h2>
        <p id="ri-resume-reason" className="mt-1 font-sans text-sm text-muted">
          {contextLost ? "Graphics recovering — Resume returns when they do." : "The watch is still."} <span data-build-tag>build {BUILD_TAG}</span>
        </p>
        <ul className="mt-4 space-y-3">
          {HERO_ORDER.map((id) => {
            const h = party[id];
            const stats = heroStats(id, h.level, flags);
            // Paused mid-battle, fighters carry live vigor/div; s.party is
            // the stale pre-battle copy the menu used to display.
            const live = fighters.find((f) => f.id === id);
            const vigor = live ? live.vigor : h.vigor;
            const div = live ? live.div : h.div;
            const vigorMax = live ? live.vigorMax : stats.vigorMax;
            const divMax = live ? live.divMax : stats.divMax;
            return (
              <li key={id}>
                <p className="font-sans text-sm text-paper">{HEROES[id].name} · Lv {live?.level ?? h.level} · {HEROES[id].role}</p>
                <p className="font-sans text-xs text-muted">
                  Vigor {vigor}/{vigorMax} · Divination {div}/{divMax} · Atk {stats.atk} · Def {stats.def} · Education {h.xp}/{xpToNext(h.level)}
                </p>
              </li>
            );
          })}
        </ul>
        <p className="mt-4 font-sans text-sm text-paper">Potions {items.potion} · Antidotes {items.antidote}</p>
        {toast && (
          <p role="status" className="mt-2 rounded-full bg-paper/10 px-3 py-1.5 font-sans text-sm text-paper">
            {toast}
          </p>
        )}
        {marks.length > 0 && <p className="mt-1 font-sans text-xs text-muted">{marks.join(" · ")}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" data-autofocus aria-describedby={contextLost ? "ri-resume-reason" : undefined} disabled={contextLost} className="min-h-11 rounded-full bg-paper px-4 font-sans text-ink disabled:cursor-not-allowed disabled:opacity-40" onClick={resume}>Resume</button>
          <button type="button" disabled={items.potion <= 0} aria-label={items.potion <= 0 ? "Use dose, no potions left" : undefined} className="min-h-11 rounded-full px-4 font-sans text-paper leak-ring disabled:opacity-40" onClick={potion}>Use dose ({items.potion})</button>
          <button type="button" data-antidote disabled={items.antidote <= 0} aria-label={items.antidote <= 0 ? "Use antidote, none left" : undefined} className="min-h-11 rounded-full px-4 font-sans text-paper leak-ring disabled:opacity-40" onClick={antidote}>Use antidote ({items.antidote})</button>
          <button type="button" data-pause-save className="min-h-11 rounded-full px-4 font-sans text-paper leak-ring" onClick={() => save("halted")}>Save</button>
          <button type="button" aria-pressed={hi} className="toggle-btn min-h-11 rounded-full px-4 font-sans text-paper leak-ring" onClick={contrast}>Contrast</button>
          <button type="button" aria-pressed={!musicMuted} className="toggle-btn min-h-11 rounded-full px-4 font-sans text-paper leak-ring" onClick={toggleMusicMute}>Music</button>
          <button type="button" aria-pressed={!sfxMuted} className="toggle-btn min-h-11 rounded-full px-4 font-sans text-paper leak-ring" onClick={toggleSfxMute}>Sound effects</button>
          <button type="button" aria-pressed={qteExtended} className="toggle-btn min-h-11 rounded-full px-4 font-sans text-paper leak-ring" onClick={toggleQteExtended}>Longer reaction time</button>
          <button type="button" className="min-h-11 rounded-full px-4 font-sans text-danger" onClick={title}>Title</button>
        </div>
      </div>
    </div>
  );
}

// Save / Load (UI plan v0.8): a load-only autosave row above three manual slots.
// From Title -> Continue it only loads; from Halted -> Save it saves and loads.
function SaveLoadGate() {
  const open = useGame((s) => s.saveMenu);
  return open ? <SaveLoad /> : null;
}

function saveLine(sv: Save) {
  const mode = sv.dose === "full" ? "Full three hundred" : "20-minute trial";
  return `${REGION_META[sv.region]?.name ?? sv.region} · ${mode} · ${formatTime(sv.remainingMs)} left`;
}

function savedWhen(sv: Save) {
  if (!sv.savedAt) return "Saved · from the old one-slot save (no time recorded)";
  return `Saved · ${new Date(sv.savedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
}

function SlotBody({ sv }: { sv: Save | null }) {
  if (!sv) return <p className="mt-2 font-sans text-sm text-muted">Empty</p>;
  return (
    <>
      <p className="mt-1 font-sans text-sm text-paper">{saveLine(sv)}</p>
      <p className="font-sans text-xs text-muted">{HERO_ORDER.map((id) => `${HEROES[id].name.split(" ")[0]} Lv ${sv.party[id]?.level ?? "?"}`).join(" · ")}</p>
      <p className="font-sans text-[11px] text-muted">{savedWhen(sv)}</p>
    </>
  );
}

function SaveLoad() {
  const from = useGame((s) => s.saveMenu);
  const saves = useGame((s) => s.saves);
  const sel = useGame((s) => s.saveSel);
  const confirm = useGame((s) => s.saveConfirm);
  const select = useGame((s) => s.selectSlot);
  const requestSave = useGame((s) => s.requestSave);
  const overwrite = useGame((s) => s.confirmOverwrite);
  const cancel = useGame((s) => s.cancelSaveConfirm);
  const load = useGame((s) => s.loadFrom);
  const contextLost = useGame((s) => s.contextLost); // round 21: Load entry held, Save stays
  const back = useGame((s) => s.closeSaveLoad);
  const region = useGame((s) => s.region);
  const remaining = useGame((s) => s.remainingMs);
  const assetsReady = useGame((s) => s.assetsReady);
  const notices = useGame((s) => s.saveNotices);
  const toast = useGame((s) => s.toast);
  const canSave = from === "halted";
  // Back returns focus to the button that opened this screen (Halted's
  // Save, or Title's Continue); a Load lands in explore and the
  // useModal fallback chain takes over (round 12).
  const modalRef = useModal<HTMLDivElement>(canSave ? "[data-pause-save]" : "[data-continue]");
  // Confirm closes (Cancel, Esc/B, outside click, or Overwrite): its
  // focused button unmounts, so focus fell to <body> and the Tab trap
  // (a keydown listener on the panel) never saw another Tab. Hand focus
  // back to the Save button that opened it (round 9).
  const wasConfirm = useRef(false);
  useEffect(() => {
    if (confirm !== null) { wasConfirm.current = true; return; }
    if (!wasConfirm.current) return;
    wasConfirm.current = false;
    const target = modalRef.current?.querySelector<HTMLElement>("[data-save-slot]") ?? modalRef.current?.querySelector<HTMLElement>("[data-back]");
    target?.focus();
  }, [confirm, modalRef]);
  const loadIt = (w: SaveWhere) => load(w);
  const btn = "pointer-events-auto min-h-11 rounded-full px-4 font-sans text-sm disabled:opacity-40";
  return (
    <div data-save-load={from} className="pointer-events-auto absolute inset-0 z-40 flex overflow-y-auto bg-ink/85 p-4" onClick={(e) => { if (e.target !== e.currentTarget) return; if (confirm !== null) cancel(); else back(); }}>
      <div ref={modalRef} role="dialog" aria-modal="true" aria-label="Save and load" tabIndex={-1} className="m-auto w-full max-w-3xl rounded-3xl bg-ink p-5 leak-ring" onPointerDown={(e) => { if (confirm === null) return; if (!(e.target as HTMLElement).closest("[data-overwrite-confirm]")) cancel(); }}>
        <h2 className="text-center font-display text-3xl text-paper">Save / Load</h2>
        {canSave && <p className="mt-1 text-center font-sans text-sm text-muted">Current run · {REGION_META[region].name} · {formatTime(remaining)} left</p>}
        <p className="text-center font-sans text-xs text-muted">Back / B / Start / Esc · {canSave ? "returns to Halted" : "returns to Title"}</p>
        {(contextLost || !assetsReady || !saves.auto || !saves.slots[sel]) && (
          <p id="ri-load-reason" role="status" className="mt-1 text-center font-sans text-sm text-paper">
            {[
              contextLost ? `Loading is held while graphics recover.${canSave ? " Saving still works." : ""}` : !assetsReady ? `Loading is held while models load.${canSave ? " Saving still works." : ""}` : null, // round 25: title load-only has no saving to promise
              !saves.auto ? "Autosave is empty — nothing to load there." : null,
              !saves.slots[sel] ? `Slot ${sel + 1} is empty — nothing to load there.` : null,
            ].filter(Boolean).join(" ")}
          </p>
        )}
        {/* Round 15: "Saved under the watch." landed in the toast behind
            this modal (inert Halted), so SR users heard no confirmation. */}
        {toast && <p role="status" aria-live="polite" className="mt-2 text-center font-sans text-sm text-paper">{toast}</p>}
        {notices.length > 0 && (
          <div role="alert" className="mx-auto mt-3 max-w-md rounded-2xl bg-ink px-4 py-3 ring-2 ring-danger">
            {notices.map((n) => (
              <p key={n} className="font-sans text-sm text-paper">{n}</p>
            ))}
          </div>
        )}
        <div data-autosave-row inert={confirm !== null} className="mt-4 flex items-center gap-3 rounded-2xl px-4 py-3 leak-ring">
          <div className="min-w-0 flex-1">
            <p className="font-sans text-sm text-paper">Autosave · not a manual slot</p>
            <SlotBody sv={saves.auto} />
            <p className="font-sans text-[11px] text-muted">Load only · written at region entrances and at the start checkpoint · a manual Save cannot overwrite this row</p>
          </div>
          <button type="button" data-load-auto aria-label={!saves.auto ? "Load autosave, empty — nothing to load" : undefined} aria-describedby={!saves.auto || contextLost || !assetsReady ? "ri-load-reason" : undefined} className={`${btn} bg-paper text-ink`} disabled={!saves.auto || !assetsReady || contextLost} onClick={() => loadIt("auto")}>Load</button>
        </div>
        <div inert={confirm !== null} className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          {saves.slots.map((sv, i) => (
            <button
              key={i}
              type="button"
              data-slot={i + 1}
              aria-pressed={sel === i}
              onClick={() => select(i)}
              className={`pointer-events-auto min-h-24 rounded-2xl px-4 py-3 text-left ${sel === i ? "bg-paper/10 ring-2 ring-paper" : "leak-ring"}`}
            >
              <p className="flex justify-between font-sans text-sm text-paper"><span>Slot {i + 1}</span>{sel === i && <span className="text-xs text-muted">selected</span>}</p>
              <SlotBody sv={sv} />
            </button>
          ))}
        </div>
        <div inert={confirm !== null} className="mt-4 flex flex-wrap justify-center gap-2">
          <button type="button" data-load-slot aria-label={!saves.slots[sel] ? `Load slot ${sel + 1}, empty — nothing to load` : undefined} aria-describedby={!saves.slots[sel] || contextLost || !assetsReady ? "ri-load-reason" : undefined} className={`${btn} text-paper leak-ring`} disabled={!saves.slots[sel] || !assetsReady || contextLost} onClick={() => loadIt(sel as SaveWhere)}>Load slot {sel + 1}</button>
          {canSave && (
            <button type="button" data-save-slot className={`${btn} bg-paper text-ink`} onClick={() => requestSave(sel)}>Save to slot {sel + 1}</button>
          )}
          <button type="button" data-back className={`${btn} text-paper leak-ring`} onClick={back}>Back</button>
        </div>
        {confirm !== null && (
          <div role="alertdialog" aria-modal="true" aria-label={`Overwrite slot ${confirm + 1}?`} data-overwrite-confirm data-modal-nested className="mx-auto mt-4 max-w-md rounded-2xl bg-ink px-4 py-3 text-center ring-2 ring-paper">
            <p className="font-display text-xl text-paper">Overwrite slot {confirm + 1}?</p>
            {saves.slots[confirm] && <p className="font-sans text-sm text-muted">{saveLine(saves.slots[confirm]!)} will be replaced.</p>}
            <p className="font-sans text-xs text-muted">This cannot be undone. Manual Save never writes the autosave row.</p>
            <div className="mt-3 flex justify-center gap-2">
              <button type="button" autoFocus data-cancel className={`${btn} bg-paper text-ink`} onClick={cancel}>Cancel</button>
              <button type="button" data-overwrite className={`${btn} text-paper leak-ring`} onClick={overwrite}>Overwrite</button>
            </div>
            <p className="mt-1 font-sans text-[11px] text-muted">Esc, B and Start cancel and stay here.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function GameOver() {
  const joke = useGame((s) => s.joke);
  const region = useGame((s) => s.region);
  const retry = useGame((s) => s.retry);
  const title = useGame((s) => s.toTitle);
  const assetsReady = useGame((s) => s.assetsReady);
  const contextLost = useGame((s) => s.contextLost); // round 21 entry gate
  const reason = useGame((s) => s.failReason);
  const [n, setN] = useState(0);
  const [done, setDone] = useState(false);
  useEffect(() => {
    // Round 22: typewriter held while graphics are lost / tab
    // hidden — the joke must not finish unseen behind the banner.
    if (contextLost) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Round 25: reduced-motion finished the joke instantly even in
    // a hidden tab, so Retry appeared (and took focus) unseen.
    if (reduce && document.hidden) {
      const onVis = () => { if (!document.hidden) { setN(joke.length); setDone(true); document.removeEventListener("visibilitychange", onVis); } };
      document.addEventListener("visibilitychange", onVis);
      return () => document.removeEventListener("visibilitychange", onVis);
    }
    if (reduce) {
      setN(joke.length);
      setDone(true);
      return;
    }
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setN((v) => {
        if (v >= joke.length) {
          window.clearInterval(id);
          setDone(true);
          return v;
        }
        return v + 1;
      });
    }, 42);
    return () => window.clearInterval(id);
  }, [joke, contextLost]);
  const modalRef = useModal<HTMLDivElement>();
  // Round 14: buttons appear after the typewriter, and Retry disables
  // itself when the asset gate closes — both stranded focus on <body>
  // or the dialog shell. Land on Retry (or Main menu while gated).
  useEffect(() => {
    if (!done) return;
    const cur = document.activeElement;
    if (!cur || cur === document.body || cur === modalRef.current) focusLandmark();
  }, [done, assetsReady, modalRef]);
  return (
    <div ref={modalRef} role="alertdialog" aria-modal="true" aria-label="Game over" tabIndex={-1} className="pointer-events-auto absolute inset-0 grid place-items-center bg-ink/88 p-5" data-region={region}>
      <div className="w-full max-w-lg text-center">
        <p className="font-display text-5xl text-paper">Noooo!</p>
        <div className="mx-auto mt-4 w-fit" data-stage={4}>
          <div className="capsule scale-125">
            <i className="drip" />
          </div>
        </div>
        <p className="mt-6 font-display text-2xl leading-snug text-paper" aria-hidden>{joke.slice(0, n)}</p>
        <p role="alert" className="sr-only">Game over. {joke} Walter's time has run out. You failed.{reason === "wipe" ? " The party is down." : ""}</p>
        {done && <p className="mt-3 font-sans text-base text-muted">Walter's time has run out… You failed.</p>}
        {done && reason === "wipe" && <p className="mt-1 font-sans text-sm text-muted">The party is down. {JOKES[region] ? "" : ""}</p>}
        {done && (!assetsReady || contextLost) && (
          <p id="ri-retry-reason" role="status" className="mt-3 font-sans text-sm text-paper">
            {contextLost ? "Retry is held while graphics recover." : "Retry is held while models load."}
          </p>
        )}
        {done && (
          <div className="mt-6 flex justify-center gap-3">
            <button type="button" data-retry autoFocus aria-describedby={!assetsReady || contextLost ? "ri-retry-reason" : undefined} disabled={!assetsReady || contextLost} className="min-h-12 rounded-full bg-good px-5 font-sans text-ink disabled:opacity-40" onClick={retry}>Retry</button>
            <button type="button" data-main-menu className="min-h-12 rounded-full bg-danger px-5 font-sans text-paper" onClick={title}>Main menu</button>
          </div>
        )}
      </div>
    </div>
  );
}

function Success() {
  const modalRef = useModal<HTMLDivElement>();
  const title = useGame((s) => s.toTitle);
  const again = useGame((s) => s.start);
  const contextLost = useGame((s) => s.contextLost); // round 21 entry gate
  const dose = useGame((s) => s.dose);
  return (
    <div ref={modalRef} role="dialog" aria-modal="true" aria-label="Delivered" tabIndex={-1} className="pointer-events-auto absolute inset-0 grid place-items-center bg-ink/75 p-5">
      <div className="max-w-lg text-center">
        <p className="font-sans text-xs tracking-widest text-muted uppercase">Delivered</p>
        <h2 className="mt-2 font-display text-4xl text-paper">Dad, I got the medicine!</h2>
        <p className="mt-3 font-sans text-base text-paper/90">Walter's breath catches, then deepens. The cracked pill holds.</p>
        {contextLost && <p id="ri-again-reason" role="status" className="mt-3 font-sans text-sm text-paper">Again is held while graphics recover.</p>}
        <div className="mt-6 flex justify-center gap-3">
          <button type="button" data-autofocus data-again aria-describedby={contextLost ? "ri-again-reason" : undefined} disabled={contextLost} className="min-h-12 rounded-full bg-paper px-5 font-sans text-ink disabled:opacity-40" onClick={() => again(dose)}>Again</button>
          <button type="button" data-main-menu className="min-h-12 rounded-full px-5 font-sans text-paper leak-ring" onClick={title}>Main menu</button>
        </div>
      </div>
    </div>
  );
}

function Victory() {
  const contextLost = useGame((s) => s.contextLost); // round 22: dismiss held blind
  const v = useGame((s) => s.victory);
  const close = useGame((s) => s.dismissVictory);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  // Pointer-hover holds the card; focus must NOT: the card focuses
  // itself on open, so an onFocus hold kept it up forever (round 9).
  const [held, setHeld] = useState(false);
  const tabVisible = useTabVisible();
  const fanfaredFor = useRef<object | null>(null);
  useEffect(() => {
    // Round 26: fanfare moved here from the store — played there it
    // dropped into a hidden/lost tab and never replayed (audio drops,
    // round 25), so a hidden victory returned silent. Once per card,
    // only when it can actually be heard.
    if (!v || contextLost || !tabVisible || fanfaredFor.current === v) return;
    fanfaredFor.current = v;
    playSfx("Victory Fanfare");
  }, [v, contextLost, tabVisible]);
  useEffect(() => {
    // Round 23: mounting while lost stole focus from the banner to
    // a card that could not be read; on restore it never refocused,
    // so the summary was never announced. Skip blind, focus on
    // restore (cleanup below only restores on unmount/dismiss —
    // a context flip re-runs this effect, so guard the restore).
    // Round 26: + hidden tab — focus (the announcement) was stolen
    // blind and never re-fired on return, unlike talk/toast/QTE.
    if (!v || contextLost || !tabVisible) return;
    const prev = document.activeElement as HTMLElement | null;
    const btn = btnRef.current;
    btn?.focus();
    return () => {
      if (useGame.getState().victory) return; // context flip, not dismiss
      // Auto-dismiss used to drop focus to <body>; hand it back. The
      // pre-victory control is usually a battle button that unmounted
      // with the fight, so fall back to the explore Menu button.
      const cur = document.activeElement;
      if (cur !== document.body && cur !== btn) return;
      if (prev && prev !== document.body && document.contains(prev)) prev.focus();
      else document.querySelector<HTMLElement>("[data-menu]")?.focus();
    };
  }, [v, contextLost, tabVisible]);
  useEffect(() => {
    // Round 26: + hidden — the 6s auto-dismiss expired unseen in a
    // hidden tab and the summary was gone before return.
    if (!v || held || contextLost || !tabVisible) return;
    const id = window.setTimeout(close, 6000);
    return () => window.clearTimeout(id);
  }, [v, close, held, contextLost, tabVisible]);
  if (!v) return null;
  return (
    <button ref={btnRef} type="button" data-victory disabled={contextLost} aria-label={`Victory. ${v.foes}. Plus ${v.xp} XP each. ${v.levels.join(". ")} ${v.items.length ? `Found: ${v.items.join(", ")}.` : "No items."} ${contextLost ? "Held while graphics recover." : "Dismiss victory summary."}`} className="pointer-events-auto absolute top-1/4 left-1/2 w-72 max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-3xl bg-ink/90 p-4 text-center leak-ring" onClick={close} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}>
      <span role="status" className="block font-sans text-xs tracking-widest text-muted uppercase">Victory</span>
      <span className="block mt-1 font-display text-lg leading-snug text-paper">{v.foes}</span>
      <span className="block mt-2 font-sans text-sm text-paper">+{v.xp} XP each</span>
      {v.levels.map((l) => (
        <span key={l} className="block font-sans text-sm text-good">{l}</span>
      ))}
      <span className="block mt-1 font-sans text-sm text-paper/85">{v.items.length ? `Found: ${v.items.join(", ")}` : "No items."}</span>
      <span className="block mt-2 font-sans text-xs text-muted">The path is clear.</span>
    </button>
  );
}

function Toast() {
  const toast = useGame((s) => s.toast);
  const toastSeq = useGame((s) => s.toastSeq);
  const contextLost = useGame((s) => s.contextLost);
  const tabVisible = useTabVisible();
  const floats = useGame((s) => s.floats);
  if (!toast && floats.length === 0) return null;
  return (
    <>
      <div className="absolute top-28 left-1/2 flex -translate-x-1/2 flex-col items-center gap-1">
        {toast && <p className="rounded-full bg-ink/85 px-4 py-2 text-center font-sans text-sm text-paper">{toast}</p>}
        {/* Round 25: a toast landing hidden/context-lost announced
            to nobody and never repeated. This announcer remounts
            (new key) when the tab/context returns, so it speaks
            then; the visual pill above carries no live role. */}
        {toast && tabVisible && !contextLost && <p key={`${toastSeq}-announce`} role="status" aria-live="polite" className="sr-only">{toast}</p>}
        {floats
          .filter((f) => !f.target || !anchors[f.target])
          .map((f) => (
            <p key={f.id} className={`float-in font-display text-2xl ${f.tone === "heal" ? "text-good" : "text-paper"}`}>{f.text}</p>
          ))}
      </div>
      {floats
        .filter((f) => f.target && anchors[f.target])
        .map((f) => {
          const a = anchors[f.target!];
          // a string of hits lands several numbers on one target: spread them over
          // three lanes (by id) so neighbours never sit on top of each other
          const lane = f.id % 3;
          return (
            <p
              key={f.id}
              data-float-target={f.target}
              className={`float-in absolute -translate-x-1/2 -translate-y-full font-display text-3xl drop-shadow-[0_2px_2px_rgba(0,0,0,0.9)] ${f.tone === "heal" ? "text-good" : "text-paper"}`}
              style={{ left: `calc(${a.x}% + ${(lane - 1) * 46}px)`, top: `calc(${a.y}% - ${lane * 14}px)` }}
            >
              {f.text}
            </p>
          );
        })}
    </>
  );
}

