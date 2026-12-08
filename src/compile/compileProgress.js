/**
 * Map a `compileCode` onProgress event into a concise button label and fuller
 * detail string for the Run button while an in-browser compile is active.
 */
export function formatCompileProgress(event) {
  if (!event) return null;
  const phase = String(event.phase || '').toLowerCase();
  const detail = String(event.detail || event.message || '').trim();
  const percent = Number.isFinite(event.percent) ? Math.max(0, Math.min(100, Math.round(event.percent))) : null;

  if (phase === 'fetch' || phase === 'download') {
    const sizeMatch = detail.match(/(\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?\s*(?:MB|MiB))/i);
    const label = sizeMatch ? `Downloading ${sizeMatch[1]}…` : 'Downloading…';
    return { label, detail: detail || label, percent };
  }
  if (phase === 'unpack') {
    return { label: 'Unpacking…', detail: detail || 'Unpacking core pack…', percent };
  }
  if (
    phase === 'module'
    || phase === 'vfs'
    || phase === 'pack'
    || phase === 'pack-cache'
    || phase === 'aux'
    || phase === 'aux-cache'
    || phase === 'cache'
    || phase === 'browser-start'
  ) {
    return { label: 'Preparing compiler…', detail: detail || 'Preparing in-browser compiler…', percent };
  }
  if (phase === 'step') {
    if (/\b(lld|link)\b/i.test(detail)) {
      return { label: 'Linking…', detail: detail || 'Linking firmware…', percent };
    }
    if (/\b(objcopy|uf2|esptool|merge|package)\b/i.test(detail)) {
      return { label: 'Packaging…', detail: detail || 'Packaging firmware…', percent };
    }
    return { label: 'Compiling…', detail: detail || 'Compiling sketch…', percent };
  }
  if (phase === 'fallback') {
    return { label: 'Compiling (backend)…', detail: detail || 'Falling back to backend compiler…', percent };
  }
  if (phase === 'browser-done' || phase === 'done' || phase === 'reuse') {
    return { label: 'Finalizing…', detail: detail || 'Finalizing build…', percent: percent ?? 100 };
  }
  return { label: 'Compiling…', detail: detail || 'Compiling…', percent };
}

