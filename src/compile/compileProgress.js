/**
 * Map a `compileCode` onProgress event into a concise button label and fuller
 * detail string for the Run button while an in-browser compile is active.
 */
export function formatCompileProgress(event) {
  if (!event) return null;
  const phase = String(event.phase || '').toLowerCase();
  const detail = String(event.detail || event.message || '').trim();

  if (phase === 'fetch' || phase === 'download') {
    const sizeMatch = detail.match(/(\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?\s*MiB)/i);
    const label = sizeMatch ? `Downloading ${sizeMatch[1]}…` : 'Downloading compiler…';
    return { label, detail: detail || label };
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
    return { label: 'Preparing compiler…', detail: detail || 'Preparing in-browser compiler…' };
  }
  if (phase === 'step') {
    if (/\b(lld|link)\b/i.test(detail)) {
      return { label: 'Linking…', detail: detail || 'Linking firmware…' };
    }
    if (/\b(objcopy|uf2|esptool|merge|package)\b/i.test(detail)) {
      return { label: 'Packaging…', detail: detail || 'Packaging firmware…' };
    }
    return { label: 'Compiling…', detail: detail || 'Compiling sketch…' };
  }
  if (phase === 'fallback') {
    return { label: 'Compiling (backend)…', detail: detail || 'Falling back to backend compiler…' };
  }
  if (phase === 'browser-done' || phase === 'done' || phase === 'reuse') {
    return { label: 'Finalizing…', detail: detail || 'Finalizing build…' };
  }
  return { label: 'Compiling…', detail: detail || 'Compiling…' };
}

