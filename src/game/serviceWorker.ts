// Offline app shell registration (Dec 28 third playtest: the PWA had a
// manifest and icons but no service worker, so an installed copy could not
// open offline at all). The worker itself is public/sw.js — a static file
// copied verbatim into the build output, served from the site root so its
// scope covers the whole game.

let attempted = false;

export function registerServiceWorker(): void {
  if (attempted) return;
  attempted = true;
  // Dev servers must never be cached: a stale shell would fight HMR.
  if (!import.meta.env.PROD) return;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((err) => {
    // Offline support is an enhancement; a failed registration (private
    // window, unsupported browser) must never break the game itself.
    console.warn("[pwa] service worker registration failed", err);
  });
}
