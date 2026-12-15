import base from '../vite.config.js';
export default async (env) => {
  const c = typeof base === 'function' ? await base(env) : base;
  return { ...c, cacheDir: '.vite-cache-f4', server: { ...(c.server || {}), hmr: false } };
};
