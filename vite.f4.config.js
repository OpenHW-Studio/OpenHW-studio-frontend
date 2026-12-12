// Lane-local vite config (untracked): own dep-optimizer cache so other
// agents' vites sharing the symlinked node_modules cannot ping-pong
// re-optimize reloads into this lane's runs (HANDOVER-LANE-f4.md §2).
import base from './vite.config.js';

export default async (env) => {
  const cfg = typeof base === 'function' ? await base(env) : base;
  return { ...cfg, cacheDir: '.vite-cache-f4' };
};
