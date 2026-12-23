import { Canvas } from "@react-three/fiber";
import { useEffect } from "react";
import { setBed, setMuted, unlockAudio } from "./audio.ts";
import { keyDown, keyUp } from "./controls.ts";
import { skillsFor } from "./data.ts";
import { bindInput } from "./input.ts";
import { bindPad } from "./pad.ts";
import { World } from "./scene.tsx";
import { useGame } from "./store.ts";
import type { HeroId } from "./types.ts";

export function Game() {
  const boot = useGame((s) => s.boot);
  const region = useGame((s) => s.region);
  const phase = useGame((s) => s.phase);
  const muted = useGame((s) => s.muted);

  useEffect(() => {
    boot();
    const off = bindInput();
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      off();
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, [boot]);

  useEffect(() => {
    setMuted(muted);
  }, [muted]);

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
      const s = useGame.getState();
      // Space/Enter on a focused <button> (Start, Menu, a dialogue line) also
      // fires a click on keyup: dialogue double-advanced, then focus moved and
      // Space stopped working. Keys are handled here, so drop the default.
      if (e.code === "Space" || e.code === "Enter") {
        e.preventDefault();
        if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();
      }
      const digit =
        e.code === "Digit1" || e.code === "Numpad1"
          ? 1
          : e.code === "Digit2" || e.code === "Numpad2"
            ? 2
            : e.code === "Digit3" || e.code === "Numpad3"
              ? 3
              : e.code === "Digit4" || e.code === "Numpad4"
                ? 4
                : 0;
      // Esc: close the overwrite confirm / save screen first, else toggle pause.
      // Q = Dose and G = Regroup (0.5 s hold) in battle choose only (owner, Dec 5).
      if (e.code === "Escape") e.preventDefault();
      if (keyDown(e.code, e.repeat, s)) return;
      if (s.phase === "talk" && (e.code === "Enter" || e.code === "Space" || e.code === "KeyE")) {
        s.advanceTalk();
        return;
      }
      if ((s.phase === "qte" || s.phase === "fieldqte") && digit) {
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
    <Canvas
      className="absolute inset-0 h-full w-full"
      dpr={[1, 1.25]}
      shadows="percentage"
      camera={{ position: [0, 3, 10], fov: 48 }}
      gl={{ antialias: true, powerPreference: "high-performance" }}
    >
      <World />
    </Canvas>
  );
}
