// SCRATCH ONLY (untracked, engine §fee2e lane): wraps repo vite.config.js,
// adds the engine-tree vendor paths to watch.ignored so concurrent engine
// rebuilds (vendor ?v= bumps during other lanes) cannot HMR-reload the page
// mid-spec and destroy long evaluates (eth 480s run window). Mirrors the
// vite.f4.config.js lane-local precedent. Repo config untouched.
import base from '../vite.config.js';

export default async (env) => {
  const cfg = typeof base === 'function' ? await base(env) : base;
  const ignored = [...(cfg.server?.watch?.ignored || [])];
  for (const p of ['**/site/vendor/**', '**/stm32-periph-wasm/**', '**/*.md', '**/vendor/**']) {
    if (!ignored.includes(p)) ignored.push(p);
  }
  return {
    ...cfg,
    cacheDir: '.vite-cache-fee2e',
    server: {
      ...cfg.server,
      watch: { ...(cfg.server?.watch || {}), ignored },
    },
  };
};
