// Esp32sc e2e stability: serve the normal app with HMR disabled so another
// agent's source edits cannot reload the page mid-run. Port 5182.
import baseConfig from './vite.config.js';
export default async (env) => {
  const c = typeof baseConfig === 'function' ? await baseConfig(env) : baseConfig;
  return { ...c, server: { ...(c.server || {}), hmr: false, port: 5182 } };
};
