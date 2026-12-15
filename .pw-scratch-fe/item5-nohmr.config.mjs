// Item5 lane: own dep-optimizer cache + HMR off (concurrent lane edits
// in this wt must not reload the page mid-run).
import base from '../vite.config.js';

export default async (env) => {
  const cfg = typeof base === 'function' ? await base(env) : base;
  return {
    ...cfg,
    cacheDir: '.vite-cache-item5',
    server: { ...(cfg.server || {}), hmr: false },
  };
};
