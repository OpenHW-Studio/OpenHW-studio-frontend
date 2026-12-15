// Lane-local vite config for the DHT timing runs: own dep-optimizer
// cache (same dir as vite.f4.config.js) + HMR off so no file watch or
// optimizer reload can destroy the page mid-run.
import base from '../vite.config.js';

export default async (env) => {
  const cfg = typeof base === 'function' ? await base(env) : base;
  return { ...cfg, cacheDir: '.vite-cache-f4', server: { ...(cfg.server || {}), hmr: false } };
};
