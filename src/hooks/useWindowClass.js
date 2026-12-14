import { useState, useEffect } from "react";

/**
 * Window-size classes — the single source of truth for adaptive layout.
 *
 * Based on the *window* width (not the device screen), so split-screen,
 * foldables, desktop window resizing and Capacitor all behave sensibly:
 *   compact  < 600dp    phone portrait — one pane at a time
 *   medium   600–839dp  large phones landscape / small tablets — deliberate 2-pane
 *   expanded >= 840dp   tablets landscape / desktop — full multi-pane
 *
 * Widths in CSS px (≈dp at mdpi; with viewport meta, mobile browsers
 * report CSS px — close enough for layout breakpoints).
 *
 * Legacy compat: `useIsMobile()` with the old 768px breakpoint is kept
 * for existing callers. `compact` maps to the old "mobile" routing
 * decision (the mobile simulator page), so migrating a caller is:
 *   const { isCompact, isMedium, isExpanded } = useWindowClass();
 */

export const WINDOW_CLASSES = Object.freeze({
  COMPACT: "compact",
  MEDIUM: "medium",
  EXPANDED: "expanded",
});

export const BREAKPOINTS = Object.freeze({ medium: 600, expanded: 840 });

function classify(width, height) {
  // Landscape phones (short height) get the compact treatment even at
  // 600–839px wide: the desktop toolbar wraps to 3 rows and eats ~40%
  // of a 360px-tall viewport. Height, not just width, decides.
  const isShortLandscape =
    typeof height === "number" && height > 0 && height < 500 && height <= width;
  if (width < BREAKPOINTS.medium || isShortLandscape) return WINDOW_CLASSES.COMPACT;
  if (width < BREAKPOINTS.expanded) return WINDOW_CLASSES.MEDIUM;
  return WINDOW_CLASSES.EXPANDED;
}

export function getWindowClass(width, height) {
  return classify(
    typeof width === "number" ? width : window.innerWidth,
    typeof height === "number" ? height : window.innerHeight
  );
}

export function useWindowClass() {
  const [windowClass, setWindowClass] = useState(() =>
    typeof window === "undefined"
      ? WINDOW_CLASSES.EXPANDED
      : classify(window.innerWidth, window.innerHeight)
  );

  useEffect(() => {
    const mqMedium = window.matchMedia(`(min-width: ${BREAKPOINTS.medium}px)`);
    const mqExpanded = window.matchMedia(`(min-width: ${BREAKPOINTS.expanded}px)`);
    const update = () => {
      // Recompute from the live window size (handles orientation
      // changes that may not fire both listeners in every browser).
      setWindowClass(classify(window.innerWidth, window.innerHeight));
    };
    update();
    mqMedium.addEventListener?.("change", update);
    mqExpanded.addEventListener?.("change", update);
    // Fallback for older engines without MediaQueryList listeners.
    if (!mqMedium.addEventListener) {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    return () => {
      mqMedium.removeEventListener?.("change", update);
      mqExpanded.removeEventListener?.("change", update);
    };
  }, []);

  return {
    windowClass,
    isCompact: windowClass === WINDOW_CLASSES.COMPACT,
    isMedium: windowClass === WINDOW_CLASSES.MEDIUM,
    isExpanded: windowClass === WINDOW_CLASSES.EXPANDED,
  };
}

/** True when the window is at least as wide as `min` breakpoint. */
export function useAtLeast(min) {
  const { windowClass } = useWindowClass();
  const rank = { compact: 0, medium: 1, expanded: 2 };
  return rank[windowClass] >= rank[min];
}

/**
 * Orientation of the *window* (not device) — used by the simulator to
 * give the canvas the long axis in landscape.
 */
export function useOrientation() {
  const [orientation, setOrientation] = useState(() =>
    typeof window === "undefined"
      ? "landscape"
      : window.innerWidth >= window.innerHeight
        ? "landscape"
        : "portrait"
  );

  useEffect(() => {
    const update = () =>
      setOrientation(window.innerWidth >= window.innerHeight ? "landscape" : "portrait");
    update();
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
    };
  }, []);

  return orientation;
}
