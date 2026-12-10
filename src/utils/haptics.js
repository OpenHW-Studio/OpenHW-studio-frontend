/**
 * Guarded tactile feedback for primary simulator actions.
 * No-ops on unsupported browsers and when reduced motion is preferred.
 */
export function pulseHaptics(pattern = 12) {
  try {
    if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    navigator.vibrate(pattern);
  } catch (_) {
    // Haptics are progressive enhancement only.
  }
}
