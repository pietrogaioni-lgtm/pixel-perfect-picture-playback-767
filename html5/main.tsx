/**
 * Standalone HTML5 entry (CrazyGames / any static host).
 * Mounts the same WhiskerGame component the TanStack route renders, with no router or server.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { WhiskerGame } from "@/components/game/WhiskerGame";
import { initPlatform, platform } from "@/game/platform";
import "@/styles.css";
import "./fonts.css";

const fill = document.getElementById("splash-fill");
const progress = (p: number) => {
  if (fill) fill.style.width = `${Math.round(p * 100)}%`;
};

function boot() {
  const el = document.getElementById("root");
  if (!el) return;

  // Start the game immediately. Platform SDK and custom fonts are enhancements,
  // not prerequisites for rendering the menu or accepting input.
  const platformReady = initPlatform().then(() => platform.loadingStart());

  createRoot(el).render(
    <StrictMode>
      <WhiskerGame />
    </StrictMode>,
  );

  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      progress(1);
      void platformReady.finally(() => platform.loadingStop());
      const splash = document.getElementById("splash");
      if (splash) {
        splash.classList.add("hide");
        setTimeout(() => splash.remove(), 500);
      }
    }),
  );
}

void boot();
