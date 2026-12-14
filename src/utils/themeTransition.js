let themeTransitionTimer = null;

/**
 * Toggle or apply `data-theme` on `<html>` with a short CSS color-fade window
 * so dark/light switches feel smooth without leaving global transitions active.
 */
export function applyThemeWithTransition(nextTheme) {
  const root = document.documentElement;
  if (themeTransitionTimer !== null) {
    clearTimeout(themeTransitionTimer);
    themeTransitionTimer = null;
  }

  root.classList.add('theme-transitioning');
  root.dataset.theme = nextTheme;

  try {
    localStorage.setItem('theme', nextTheme);
  } catch { /* storage unavailable — attribute still wins */ }

  themeTransitionTimer = setTimeout(() => {
    root.classList.remove('theme-transitioning');
    themeTransitionTimer = null;
  }, 260);

  return nextTheme;
}

