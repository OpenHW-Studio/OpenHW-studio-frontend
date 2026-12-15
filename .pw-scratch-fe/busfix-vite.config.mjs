// busfix lane: own dep-optimizer cache + HMR off (concurrent lane edits
// in this wt must not reload the page mid-run; own cacheDir so the
// pre-existing :5263 item5 server is never contended).
import base from '../vite.config.js';

export default async (env) => {
  const cfg = typeof base === 'function' ? await base(env) : base;
  return {
    ...cfg,
    cacheDir: '.pw-scratch-fe/.vite-cache-busfix',
    server: { ...(cfg.server || {}), hmr: false },
  };
};
