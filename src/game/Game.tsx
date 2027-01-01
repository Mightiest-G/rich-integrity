import { Canvas } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { resumeAudioAfterHidden, setBed, setMusicMuted, setSfxMuted, suspendAudioForHidden, unlockAudio } from "./audio.ts";
import { isActivatableTarget, isNativeActivationKey, keyDown, keyUp } from "./controls.ts";
import { skillsFor } from "./data.ts";
import { bindInput } from "./input.ts";
import { bindPad } from "./pad.ts";
import { World } from "./scene.tsx";
import { registerServiceWorker } from "./serviceWorker.ts";
import { useGame } from "./store.ts";
import type { HeroId } from "./types.ts";

export function Game() {
  // Round 18 context loss: a GPU reset / driver crash left a black
  // canvas with the watch still running and no way back but a manual
  // reload the player had to guess at. preventDefault allows the
  // browser to restore the context; pause exactly like a hidden tab
  // while it is gone, resume only that pause on restore, and offer a
  // truthful Reload if restore never comes. Round 19: state lives
  // in the store; the banner renders in ui.tsx's banner stack.
  const stallTimer = useRef(0);
  const contextLostRef = useRef(false);
  const boundCanvas = useRef<HTMLCanvasElement | null>(null);
  const onCanvasCreated = ({ gl }: { gl: { domElement: HTMLCanvasElement } }) => {
    const canvas = gl.domElement;
    // Round 19: onCreated can fire again (remount/HMR); binding twice
    // double-paused and double-timed. Bind once per canvas element.
    if (boundCanvas.current === canvas) return;
    boundCanvas.current = canvas;
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      contextLostRef.current = true;
      useGame.getState().setContextLost(true);
      suspendAudioForHidden();
      useGame.getState().setTabHidden(true);
      window.clearTimeout(stallTimer.current);
      stallTimer.current = window.setTimeout(
        () => useGame.getState().setContextLost(true, true),
        8000,
      );
    });
    canvas.addEventListener("webglcontextrestored", () => {
      window.clearTimeout(stallTimer.current);
      contextLostRef.current = false;
      useGame.getState().setContextLost(false);
      // Resume only if the tab is actually visible; a hidden tab's
      // own pause must stay until visibilitychange resumes it.
      if (!document.hidden) {
        useGame.getState().setTabHidden(false);
        resumeAudioAfterHidden();
      }
    });
  };
  useEffect(() => () => window.clearTimeout(stallTimer.current), []);
  const boot = useGame((s) => s.boot);
  const region = useGame((s) => s.region);
  const phase = useGame((s) => s.phase);
  const musicMuted = useGame((s) => s.musicMuted);
  const sfxMuted = useGame((s) => s.sfxMuted);

  useEffect(() => {
    boot();
    registerServiceWorker();
    const off = bindInput();
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    // Hidden tab: pause the watch (and the audio clock) instead of letting
    // timers fire unseen and the watch jump on resume. Showing the tab
    // resumes only a pause the hide itself caused.
    const onVisibility = () => {
      if (document.hidden) {
        suspendAudioForHidden();
        useGame.getState().setTabHidden(true);
      } else if (!contextLostRef.current) {
        // Visible again but graphics still lost: stay paused until
        // webglcontextrestored resumes (round 18).
        useGame.getState().setTabHidden(false);
        resumeAudioAfterHidden();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (document.hidden) onVisibility();
    return () => {
      off();
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [boot]);

  useEffect(() => {
    setMusicMuted(musicMuted);
  }, [musicMuted]);

  useEffect(() => {
    setSfxMuted(sfxMuted);
  }, [sfxMuted]);

  useEffect(() => {
    if (phase === "title") setBed("title");
    else if (phase === "gameover") setBed("dead");
    else if (phase === "success") setBed("success");
    else if (phase === "choose" || phase === "enemy" || phase === "qte" || phase === "fieldqte") setBed("combat");
    else setBed(region);
  }, [phase, region]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      // Round 15: Ctrl/Cmd/Alt chords belong to the browser/OS (Ctrl+1
      // tab switch answered the QTE, Ctrl+E/Q/G fired game actions).
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const s = useGame.getState();
      // Enter/Space on a focused control belongs to that control: the
      // browser fires its click natively (Start, Menu, dialogue, QTE
      // answers, save slots). The old handler preventDefaulted and blurred
      // it, so keyboard/screen-reader users could focus a button but never
      // press it. Only claim the key when focus is on the game itself —
      // that is the talk-advance path below, and it must not double-fire
      // with the dialogue button's own click.
      if (isNativeActivationKey(e.code) && isActivatableTarget(e.target)) return;
      // Round 21: gameplay keys held while graphics are lost (talk/
      // QTE/battle/explore acted blind behind the paused banner).
      // Escape stays live to open Halted; native activation above
      // keeps banner Reload / DOM menu buttons pressable, and the
      // store gates their gameplay actions themselves.
      if (s.contextLost && e.code !== "Escape") return;
      if (e.code === "Space") e.preventDefault(); // stop page scroll; talk advance below
      // Digits 1-9: battle ring/QTE use 1-4, but spell lists run to
      // 6+ at high level and 5-9 were dead keys there.
      const digitMatch = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
      const digit = digitMatch ? Number(digitMatch[1]) : 0;
      // Esc: close the overwrite confirm / save screen first, else toggle pause.
      // Q = Dose and G = Regroup (0.5 s hold) in battle choose only (owner, Dec 5).
      if (e.code === "Escape") e.preventDefault();
      if (keyDown(e.code, e.repeat, s)) return;
      if (s.phase === "talk" && (e.code === "Enter" || e.code === "Space" || e.code === "KeyE")) {
        s.advanceTalk();
        return;
      }
      if ((s.phase === "qte" || s.phase === "fieldqte") && digit >= 1 && digit <= 4) {
        s.answerQte(digit);
        return;
      }
      if (s.phase === "explore") {
        if (e.code === "KeyE") s.interact();
        if (e.code === "KeyF") s.fire();
      }
      if (s.phase === "choose" && !s.spellOpen) {
        if (digit === 1) s.abuse();
        if (digit === 2) s.openSpells();
        if (digit === 3) s.cover();
        if (digit === 4) s.skip();
      }
      if (s.phase === "choose" && s.spellOpen && digit) {
        const me = s.fighters.find((f) => f.id === s.queue[0]);
        if (!me || me.side !== "party") return;
        const skill = skillsFor(me.kind as HeroId, me.level, false)[digit - 1];
        if (skill) s.cast(skill.id);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => keyUp(e.code, useGame.getState());
    const onBlur = () => useGame.getState().holdRegroupEnd("key");
    const offPad = bindPad(() => useGame.getState());
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      offPad();
    };
  }, []);

  return (
    <>
      <Canvas
        className="absolute inset-0 h-full w-full"
        dpr={[1, 1.25]}
        shadows="percentage"
        camera={{ position: [0, 3, 10], fov: 48 }}
        gl={{ antialias: true, powerPreference: "high-performance" }}
        onCreated={onCanvasCreated}
      >
        <World />
      </Canvas>
    </>
  );
}
