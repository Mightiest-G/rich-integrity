import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Game } from "@/game/Game";
import { Overlay } from "@/game/ui";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  const [on, setOn] = useState(false);
  useEffect(() => setOn(true), []);
  return (
    <main className="relative h-dvh w-full overflow-hidden bg-ink text-paper">
      {on ? <Game /> : null}
      <Overlay />
    </main>
  );
}
