import { useState, useEffect } from 'react';

/**
 * Legacy width check, kept for existing callers (simulator routing in
 * App.jsx). New adaptive-layout code should use useWindowClass()
 * (compact <600 / medium 600–839 / expanded ≥840) — see
 * hooks/useWindowClass.js. Note the historical quirk: this defaults to
 * <768 while App.jsx's ThemeToggleButton used <=768; both preserved.
 */
export const useIsMobile = (breakpoint = 768) => {
  const [isMobile, setIsMobile] = useState(window.innerWidth < breakpoint);

  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth < breakpoint);
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [breakpoint]);

  return isMobile;
};
