import React, { useState, useEffect, useRef, useCallback, memo, Suspense } from 'react';
import { useEditorStore } from '../store/useEditorStore';
import { applyOpenHwThemes } from '../../../utils/monacoConfig';

// Perf (bundle-split): Monaco (~1MB via @monaco-editor/react + monaco-editor)
// must NOT ride the initial SimulatorPage chunk. It loads on demand the first
// time the code tab actually renders an editor, with a lightweight fallback.
const MonacoEditor = React.lazy(() => import('@monaco-editor/react').then((m) => ({ default: m.default })));
const MonacoDiffEditor = React.lazy(() => import('@monaco-editor/react').then((m) => ({ default: m.DiffEditor })));

const RightPanelEditor = memo(({
  theme,
  editorLanguage,
  editorOptions,
  activeCodeFileId,
  compareWithId,
  projectFiles,
  onSaveCodeFile,
  editingDisabled,
  isDragging // Passed to potentially suppress updates during drag if needed
}) => {
  const { code, setCode, setFileContent } = useEditorStore();
  const activeFile = (projectFiles || []).find(f => f.id === activeCodeFileId);
  const activeFileContent = activeFile ? (activeFile.content || '') : (code || '');

  const [localCode, setLocalCode] = useState(activeFileContent);
  const isInternalUpdate = useRef(false);
  const editorRef = useRef(null);
  const containerRef = useRef(null);
  const currentFileIdRef = useRef(activeCodeFileId);

  // Sync localCode with store/projectFiles code when file or content changes externally
  useEffect(() => {
    currentFileIdRef.current = activeCodeFileId;
    isInternalUpdate.current = false;
    setLocalCode(activeFileContent);
  }, [activeCodeFileId, activeFileContent]);

  // Debounced update to central store ONLY for internal user typing
  useEffect(() => {
    if (!isInternalUpdate.current) return;
    if (currentFileIdRef.current !== activeCodeFileId) return;

    const timeout = setTimeout(() => {
      if (activeCodeFileId) {
        setFileContent(activeCodeFileId, localCode);
      } else {
        setCode(localCode);
      }
    }, 300);
    return () => clearTimeout(timeout);
  }, [localCode, activeCodeFileId, setFileContent, setCode]);

  const handleBeforeMount = useCallback((monaco) => {
    // Sync: themes must exist BEFORE first paint, otherwise Monaco renders
    // the default light theme (white editor in dark mode).
    applyOpenHwThemes(monaco);
  }, []);

  const handleEditorMount = useCallback((editor, monaco) => {
    editorRef.current = editor;
    // Perf: configure themes lazily on first editor mount (main.jsx no longer
    // boots Monaco — this is now the single entry point for loader.init()).
    import('../../../utils/monacoConfig').then(({ ensureMonacoConfigured }) => {
      ensureMonacoConfigured().catch(() => {});
    });

    // Add Custom Commands to the Command Palette (F1)
    editor.addAction({
      id: 'openhw-save',
      label: 'OpenHW: Save Current File',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => onSaveCodeFile?.(activeCodeFileId)
    });
  }, [onSaveCodeFile, activeCodeFileId]);

  // Localized Resize Observer for 60fps layout updates
  useEffect(() => {
    if (!containerRef.current || !editorRef.current) return;

    const observer = new ResizeObserver(() => {
      // In real-time, we just call layout()
      // This is much faster than a React re-render of the whole panel
      editorRef.current.layout();
    });

    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  const compareFile = projectFiles.find(f => f.id === compareWithId);

  return (
    <div 
      ref={containerRef} 
      style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative', minHeight: 0 }}
      onKeyDown={(e) => {
        if (editorOptions?.readOnly) {
          // If in read-only mode, aggressively prevent typing so Monaco's suggestions don't get triggered
          // Allow only navigational keys (arrows, page up/down) or copy shortcuts if needed, 
          // or just block printable characters. 
          // Actually, blocking everything except arrows/copy is safer.
          const isNav = ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','PageUp','PageDown','Home','End'].includes(e.key);
          const isCopy = (e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'C');
          const isSelectAll = (e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A');
          if (!isNav && !isCopy && !isSelectAll) {
            e.preventDefault();
            e.stopPropagation();
          }
        }
        // Stop key events (like Backspace/Delete) from bubbling to Wokwi Simulator global listeners
        e.stopPropagation();
      }}
    >
      {compareWithId ? (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '4px 12px', background: 'var(--accent)', color: '#000', fontSize: 10, fontWeight: 800, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>COMPARING: {activeFile?.name} vs {compareFile?.name}</span>
          </div>
          <Suspense fallback={<div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text3)', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' }}>Loading editor…</div>}>
            <MonacoDiffEditor
              height="calc(100% - 20px)"
              original={compareFile?.content || ''}
              modified={localCode}
              language={editorLanguage}
              theme={theme === 'light' ? 'openhw-light' : 'openhw-dark'}
              beforeMount={handleBeforeMount}
              options={{ ...editorOptions, readOnly: true }}
            />
          </Suspense>
        </div>
      ) : (!activeCodeFileId || activeCodeFileId === 'project/diagram.json') ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, padding: 24, textAlign: 'center', background: 'var(--bg)' }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)' }}>No code file yet</div>
          <div style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--text2)', maxWidth: 340 }}>
            Add a board on the canvas first — its sketch file will appear here.
          </div>
        </div>
      ) : (
        <Suspense fallback={<div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text3)', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' }}>Loading editor…</div>}>
          <MonacoEditor
            height="100%"
            language={editorLanguage}
            theme={theme === 'light' ? 'openhw-light' : 'openhw-dark'}
            value={localCode}
            beforeMount={handleBeforeMount}
            onMount={handleEditorMount}
            onChange={v => {
              if (editorOptions?.readOnly) return;
              if (activeCodeFileId === 'project/diagram.json') return;
              if (editingDisabled) return;
              isInternalUpdate.current = true;
              setLocalCode(v || '');
            }}
            options={editorOptions}
          />
        </Suspense>
      )}
    </div>
  );
});

export default RightPanelEditor;
