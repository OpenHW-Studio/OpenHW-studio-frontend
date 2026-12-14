// Public engine API.
//
//   const engine = createEngine({ registry, overlay, catalog, policy, host });
//   engine.boards()                 → board descriptors
//   engine.board(fqbn)              → one descriptor or null
//   engine.libraries.list(opts)     → catalog rows
//   engine.libraries.rowsFor(fqbn)  → packed rows in rank order
//   engine.resolve(intent)          → effective libraries + missing keys
//   await engine.compile(intent)    → host.compile(request), or E_NO_COMPILE_HOST
//
// The engine owns FQBN/library resolution. Compilation is deliberately behind a
// host interface: a browser host posts to the worker, a Node host could run the
// same WASI worker. Without a host, compile() refuses by name — it never
// fabricates an artifact.

import { findBoard, listBoards } from './boards.js';
import { createCatalog } from './catalog.js';
import { normalizeCorePolicy, DEFAULT_CORE_POLICY } from './libraries.js';
import { resolveRequest } from './request.js';

export class EngineError extends Error {
  constructor(code, message, detail = {}) {
    super(`${code}: ${message}`);
    this.name = 'EngineError';
    this.code = code;
    this.detail = detail;
  }
}

/**
 * @param {{
 *   registry: any,
 *   overlay?: any,
 *   catalog?: any,
 *   policy?: any,
 *   host?: {compile: (request:any, handlers?:any) => Promise<any>},
 *   urlFor?: (pack:any, board:any) => string,
 * }} options
 */
export function createEngine({
  registry, overlay = {}, catalog = null, policy = DEFAULT_CORE_POLICY,
  host = null, urlFor,
} = {}) {
  if (!registry) throw new EngineError('E_REGISTRY_REQUIRED', 'createEngine needs data/fqbns.json');
  const boards = listBoards(registry, overlay, { urlFor });
  const cat = catalog ? createCatalog(catalog) : null;
  const corePolicy = normalizeCorePolicy(policy);

  function boardFor(value) {
    if (value && typeof value === 'object' && typeof value.fqbn === 'string') return value;
    const found = findBoard(boards, value);
    if (!found) throw new EngineError('E_UNKNOWN_BOARD', `unknown FQBN ${JSON.stringify(value)}`);
    return found;
  }

  const engine = {
    boards: () => boards.slice(),
    board: (fqbn) => findBoard(boards, fqbn),
    policy: corePolicy,
    catalog: cat,

    libraries: Object.freeze({
      list: (opts = {}) => (cat ? cat.list(opts) : []),
      get: (id) => (cat ? cat.get(id) : null),
      find: (opts) => (cat ? cat.find(opts) : null),
      rowsFor: (fqbn) => (cat ? cat.rowsFor(fqbn) : []),
      stats: (fqbn) => (cat ? cat.stats(fqbn) : { entries: 0, byFamily: {} }),
    }),

    /** Resolve raw intent without compiling. */
    resolve: (intent = {}) => {
      const board = boardFor(intent.board ?? intent.fqbn);
      return resolveRequest({
        ...intent,
        board,
        catalog: cat,
        policy: corePolicy,
      });
    },

    /**
     * Resolve and delegate to the host. The request keeps the caller's raw
     * fields (tabs, options, files) and adds the resolved libraries/uploads.
     * A host that returns nothing is a host bug, not a successful build.
     */
    compile: async (intent = {}, handlers = {}) => {
      if (!host || typeof host.compile !== 'function') {
        throw new EngineError(
          'E_NO_COMPILE_HOST',
          'this engine has no compile host; pass host.compile to createEngine',
        );
      }
      const board = boardFor(intent.board ?? intent.fqbn);
      const resolved = resolveRequest({
        ...intent,
        board,
        catalog: cat,
        policy: corePolicy,
      });
      const request = { ...intent, ...resolved, board };
      const result = await host.compile(request, handlers);
      if (result === undefined || result === null) {
        throw new EngineError('E_COMPILE_HOST_EMPTY', 'compile host returned no result');
      }
      return result;
    },
  };
  return Object.freeze(engine);
}

export { listBoards, normalizeBoard, findBoard } from './boards.js';
export { createCatalog, normalizeCatalog } from './catalog.js';
export { resolveRequest, normalizeUploads } from './request.js';
export {
  DEFAULT_CORE_POLICY, normalizeCorePolicy, normalizeLibraryRow, normalizeLibraryRows,
  isBuiltinLibrary, libraryKey, usesHeader, resolveLibraryRows, effectiveLibraryKeys,
} from './libraries.js';
