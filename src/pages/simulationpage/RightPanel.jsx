import React, { Suspense } from 'react';
import RightPanelEditor from './components/RightPanelEditor';
import { FileExplorerSidebar } from './components/FileExplorerSidebar';
import { PlotterManager } from './components/PlotterManager';
import { SerialTabBar, SerialOutputPane, SerialSendRow } from './components/SerialMonitor';
import { DebugPanel } from './components/DebugPanel';
import { Btn } from './Btn';
import { getBoardColors } from './projectUtils';
import { fetchLibrariesInfo } from '../../services/simulatorService';
import { fetchLibraryIndex, computeLibraryAutofill } from '../../compile/libraryAutofill.js';
import { useEditorStore } from './store/useEditorStore';
// Lazy-load the heavy Blockly editor to improve initial LCP metrics
const BlocklyEditor = React.lazy(() => import('../../components/BlocklyEditor.jsx'));
// Component Creator designer (Babel/preview) — lazy like Monaco/Blockly.
const ComponentCreatorPanel = React.lazy(
  () => import('./components/ComponentCreatorPanel.jsx'),
);

const DISABLED_FILE_SUFFIX = '.disabled';

// Perf: code-tab panel. Holds the file explorer + Monaco editor subtree so it
// can skip re-rendering on serial flushes: it only depends on codeTab via the
// parent's conditional (unmounted unless codeTab==='code'), and React.memo
// with a code-relevant prop comparator shields it from serialHistory churn
// while mounted during background serial traffic.


// Perf: code-tab panel (explorer + Monaco editor + library manager). Memoized so
// 10Hz serial flushes while the Serial tab is open don't re-render this subtree.
const CodeTabPanel = React.memo(function CodeTabPanel(props) {
  const {
    showCodeExplorer,
    explorerRef,
    isExplorerDragging,
    explorerWidth,
    theme,
    projectName,
    projectRootFiles,
    projectBoardFiles,
    projectComponentFiles,
    onApplyCreatorComponent,
    onPlaceCreatorComponent,
    onExportCreatorComponent,
    onDeleteCreatorComponent,
    appendConsoleEntry,
    activeCodeFileId,
    components,
    selected,
    setSelected,
    onOpenCodeFile,
    setCodeTab,
    onCreateCodeFile,
    onSaveCodeFile,
    onAutofillLibraryTxt,
    setFileMenu,
    setFolderMenu,
    collapsedBoards,
    setCollapsedBoards,
    boardColors,
    isActiveFileLibraryTxt,
    isActiveFileIno,
    hasBlocksInCanvas,
    isLibPanelOpen,
    setIsLibPanelOpen,
    inoManualEditEnabled,
    setInoManualEditEnabled,
    onMouseDownExplorerResize,
    onToggleCodeExplorer,
    libQuery,
    setLibQuery,
    handleSearchLibraries,
    isSearchingLib,
    libMessage,
    libResults,
    isLibraryAdded,
    handleRemoveLibraryLocal,
    handleAddLibraryLocal,
    libInstalled,
    installingLib,
    handleInstallLibrary,
    panelWidth,
    editorLanguage,
    editorOptions,
    activeFile,
    compareWithId,
    projectFiles,
    editingDisabled,
    isDragging,
    openFiles,
    onCloseCodeTab,
    setCompareWithId,
    folderMenu,
    onCreateCodeTab,
    onUploadCodeFile,
    highlightCode,
    code,
    setCode,
    boardComponentMap,
    updateComponentAttr,
    onToggleBoardFirmwareSource,
    fileMenu,
    onRenameCodeFile,
    onDuplicateCodeFile,
    onDownloadCodeFile,
    onDeleteCodeFile,
    onToggleCodeFileDisabled,
    addedLibraries,
    libMetadata,
    toggleBlocklyDisabled,
    blocklyDisabled,
    setBlocklyDisabled,
    setUseBlocklyCode,
    blocklyXml,
    blocklyGeneratedCode,
    setBlocklyXml,
    setBlocklyGeneratedCode,
    useBlocklyCode,
    editingDisabledMessage,
    serialBoardKinds,
    serialBoardSourceModes,
    isManualChangeDetected,
    demoEditorMode = null,
    isCompactPanel = false,
    blocklyPythonRef,
  } = props;
  return (

              <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, background: 'var(--bg)', position: 'relative' }}>
                {demoEditorMode === 'blocks' && (
                  <div style={{
                    padding: '8px 14px',
                    background: theme === 'light' ? 'rgba(2, 132, 199, 0.08)' : 'rgba(2, 132, 199, 0.14)',
                    borderBottom: '1px solid rgba(2, 132, 199, 0.25)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    color: 'var(--text)',
                    fontSize: 12,
                    fontWeight: 600,
                    gap: 10,
                    flexShrink: 0
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 14 }}>🧩</span>
                      <span><strong>Blocks Mode:</strong> Code is generated from blocks and is read-only. Switch to Blocks tab to make changes.</span>
                    </div>
                    <span style={{ fontSize: 10, color: '#38bdf8', background: 'rgba(2,132,199,0.2)', border: '1px solid rgba(2,132,199,0.35)', padding: '2px 8px', borderRadius: 4, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      Read-Only
                    </span>
                  </div>
                )}
                <div style={{ display: 'flex', minHeight: 0, flex: 1 }}>
                  {showCodeExplorer && (
                    <FileExplorerSidebar
                      explorerRef={explorerRef}
                      isExplorerDragging={isExplorerDragging}
                      explorerWidth={explorerWidth}
                      theme={theme}
                      projectName={projectName}
                      projectRootFiles={projectRootFiles}
                      projectBoardFiles={projectBoardFiles}
                      projectComponentFiles={projectComponentFiles}
                      activeCodeFileId={activeCodeFileId}
                      selected={selected}
                      setSelected={setSelected}
                      onOpenCodeFile={onOpenCodeFile}
                      onDownloadCodeFile={onDownloadCodeFile}
                      onUploadCodeFile={onUploadCodeFile}
                      setCodeTab={setCodeTab}
                      onCreateCodeFile={onCreateCodeFile}
                      onSaveCodeFile={onSaveCodeFile}
                      onAutofillLibraryTxt={onAutofillLibraryTxt}
                      setFileMenu={setFileMenu}
                      setFolderMenu={setFolderMenu}
                      collapsedBoards={collapsedBoards}
                      setCollapsedBoards={setCollapsedBoards}
                      boardColors={boardColors}
                      isActiveFileLibraryTxt={isActiveFileLibraryTxt}
                      isActiveFileIno={isActiveFileIno}
                      hasBlocksInCanvas={hasBlocksInCanvas}
                      isLibPanelOpen={isLibPanelOpen}
                      setIsLibPanelOpen={setIsLibPanelOpen}
                      inoManualEditEnabled={inoManualEditEnabled}
                      setInoManualEditEnabled={setInoManualEditEnabled}
                      onMouseDownExplorerResize={onMouseDownExplorerResize}
                    />
                  )}

                  {/* Small Library Panel Overlay - Absolute positioned to avoid pushing the editor */}
                  <div style={{
                    position: 'absolute',
                    top: 0,
                    bottom: 0,
                    left: 0,
                    width: isCompactPanel ? 'min(320px, calc(100vw - 32px))' : Math.min(320, panelWidth - 40),
                    background: 'var(--bg2)',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    zIndex: 100,
                    boxShadow: isLibPanelOpen ? (theme === 'light' ? '8px 0 24px rgba(0,0,0,0.08)' : '10px 0 40px rgba(0,0,0,0.5)') : 'none',
                    borderRight: '1px solid var(--border)',
                    transform: isLibPanelOpen ? 'translateX(0)' : 'translateX(-105%)',
                    transition: 'transform 0.28s cubic-bezier(0.4, 0, 0.2, 1), box-shadow 0.28s',
                    pointerEvents: isLibPanelOpen ? 'all' : 'none',
                    backdropFilter: isLibPanelOpen ? 'blur(10px)' : 'none',
                    WebkitBackdropFilter: isLibPanelOpen ? 'blur(10px)' : 'none',
                  }}>
                    <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: theme === 'light' ? 'rgba(226, 232, 240, 0.8)' : 'rgba(13, 21, 37, 0.8)' }}>
                      <span style={{ fontSize: 11, fontWeight: 800, color: 'var(--accent)', textTransform: 'uppercase', letterSpacing: 1 }}>Library Manager</span>
                      <button
                        onClick={() => setIsLibPanelOpen(false)}
                        style={{ background: 'transparent', border: 'none', color: 'var(--text3)', cursor: 'pointer', fontSize: 14, padding: '4px' }}
                        className="hover:text-[var(--red)] transition-colors"
                      >
                        ✕
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden', padding: 12 }}>
                      <form onSubmit={handleSearchLibraries} style={{ display: 'flex', gap: 6, marginBottom: 16 }}>
                        <input
                          className="bg-[var(--card)] border border-[var(--border)] text-[var(--text)] px-3 py-2 rounded-xl text-xs outline-none font-inherit flex-1 focus:border-[var(--accent)] transition-all shadow-sm"
                          placeholder="Search Arduino library..."
                          value={libQuery}
                          onChange={e => setLibQuery(e.target.value)}
                        />
                        <Btn color="var(--accent)" disabled={isSearchingLib} style={{ borderRadius: '10px' }}>
                          {isSearchingLib ? '...' : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>}
                        </Btn>
                      </form>

                      {libMessage && (
                        <div style={{ padding: '10px 14px', borderRadius: 8, marginBottom: 14, fontSize: 12, background: libMessage.type === 'error' ? 'rgba(239,68,68,0.08)' : 'rgba(34,197,94,0.08)', color: libMessage.type === 'error' ? '#ef4444' : '#22c55e', border: `1px solid ${libMessage.type === 'error' ? 'rgba(239,68,68,0.2)' : 'rgba(34,197,94,0.2)'}`, animation: 'slideDown 0.2s ease-out' }}>
                          {libMessage.text}
                        </div>
                      )}

                      <div className="panel-scroll" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10, paddingRight: 4 }}>
                        {libResults.length > 0 && <div style={{ fontSize: 10, fontWeight: '800', color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: 1.2, marginTop: 4, opacity: 0.6 }}>Search Results</div>}
                        {libResults.map((lib, idx) => (
                          <div key={idx} style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: 12, transition: 'transform 0.15s' }} className="hover:scale-[1.01] hover:border-[var(--accent)] transition-all">
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 }}>
                              <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                                <div style={{ fontWeight: 800, fontSize: 13, color: 'var(--accent)', wordBreak: 'break-word', letterSpacing: -0.2 }}>{lib.name}</div>
                                {lib.author && <div style={{ fontSize: 10, color: 'var(--text3)', marginTop: 2, fontWeight: 500 }}>{lib.author}</div>}
                              </div>
                              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                <a
                                  href={`https://www.arduino.cc/reference/en/libraries/${(lib.name || '').toLowerCase().replace(/ /g, '-')}/`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  style={{
                                    display: 'flex',
                                    padding: '5px',
                                    borderRadius: '6px',
                                    color: 'var(--text3)',
                                    background: 'rgba(255,255,255,0.02)',
                                    border: '1px solid var(--border)',
                                    cursor: 'pointer',
                                    transition: 'all 0.15s'
                                  }}
                                  className="hover:text-[var(--accent)] hover:border-[var(--accent)] hover:bg-[rgba(0,255,255,0.05)]"
                                  title="View on Arduino Website"
                                >
                                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                                    <polyline points="15 3 21 3 21 9" />
                                    <line x1="10" y1="14" x2="21" y2="3" />
                                  </svg>
                                </a>
                                {isLibraryAdded(lib.name) ? (
                                  <Btn
                                    color="var(--red)"
                                    onClick={() => handleRemoveLibraryLocal(lib.name)}
                                    style={{ padding: '4px 10px', fontSize: 10, borderRadius: '8px' }}
                                  >
                                    Remove
                                  </Btn>
                                ) : (
                                  <Btn
                                    color="var(--accent)"
                                    onClick={() => handleAddLibraryLocal(lib)}
                                    style={{ padding: '4px 10px', fontSize: 10, borderRadius: '8px' }}
                                  >
                                    Add
                                  </Btn>
                                )}
                              </div>
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--text2)', marginBottom: 8, lineHeight: 1.4, opacity: 0.9 }}>{lib.sentence}</div>
                            <div style={{ display: 'flex', gap: 10, fontSize: 10, color: 'var(--text3)', fontFamily: 'JetBrains Mono, monospace', fontWeight: 600 }}>
                              <span style={{ color: 'var(--accent)', opacity: 0.8 }}>v{lib.version}</span>
                            </div>
                          </div>
                        ))}

                        <div style={{ fontSize: 10, fontWeight: '800', color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: 1.2, marginTop: 14, opacity: 0.6 }}>Libraries in library.txt</div>
                        {addedLibraries.length === 0 ? (
                          <div style={{ fontSize: 12, color: 'var(--text3)', padding: '20px 0', textAlign: 'center', opacity: 0.5 }}>No libraries specified.</div>
                        ) : (
                          addedLibraries.map((lib, idx) => {
                            const meta = libMetadata[lib.name.toLowerCase()] || {};
                            return (
                              <div key={idx} style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: 12, opacity: 0.85 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 4 }}>
                                  <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                                    <div style={{ fontWeight: 800, fontSize: 13, color: 'var(--text)', wordBreak: 'break-word', letterSpacing: -0.2 }}>{meta.name || lib.name}</div>
                                    {meta.author && <div style={{ fontSize: 10, color: 'var(--text3)', marginTop: 2, fontWeight: 500 }}>{meta.author}</div>}
                                  </div>
                                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                    <a
                                      href={meta.website || `https://www.arduino.cc/reference/en/libraries/${(lib.name || '').toLowerCase().replace(/ /g, '-')}/`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      style={{
                                        display: 'flex',
                                        padding: '5px',
                                        borderRadius: '6px',
                                        color: 'var(--text3)',
                                        background: 'rgba(255,255,255,0.02)',
                                        border: '1px solid var(--border)',
                                        cursor: 'pointer',
                                        transition: 'all 0.15s',
                                        marginLeft: 6
                                      }}
                                      className="hover:text-[var(--accent)] hover:border-[var(--accent)] hover:bg-[rgba(0,255,255,0.05)]"
                                      title="View on Arduino Website"
                                    >
                                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                                        <polyline points="15 3 21 3 21 9" />
                                        <line x1="10" y1="14" x2="21" y2="3" />
                                      </svg>
                                    </a>
                                    <Btn
                                      color="var(--red)"
                                      onClick={() => handleRemoveLibraryLocal(lib.name)}
                                      style={{ padding: '4px 10px', fontSize: 10, borderRadius: '8px' }}
                                    >
                                      Remove
                                    </Btn>
                                  </div>
                                </div>
                                {meta.sentence && (
                                  <div style={{ fontSize: 11, color: 'var(--text2)', marginBottom: 8, marginTop: 4, lineHeight: 1.4, opacity: 0.9 }}>{meta.sentence}</div>
                                )}
                                {lib.version && (
                                  <div style={{ display: 'flex', gap: 10, fontSize: 10, color: 'var(--text3)', fontFamily: 'JetBrains Mono, monospace', marginTop: 6, fontWeight: 600 }}>
                                    <span style={{ color: 'var(--accent)', opacity: 0.8 }}>v{lib.version}</span>
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1, pointerEvents: editingDisabled ? 'none' : 'auto' }}>
                    <div className="panel-scroll hide-scrollbar" style={{ display: 'flex', gap: 0, overflowX: 'auto', borderBottom: theme === 'light' ? '1px solid #cbd5e1' : '1px solid #1e2d47', background: theme === 'light' ? '#e6e7eb' : '#0d1525', scrollbarWidth: 'none', msOverflowStyle: 'none' }}>
                      {isCompactPanel && onToggleCodeExplorer && (
                        <button
                          type="button"
                          onClick={onToggleCodeExplorer}
                          title={showCodeExplorer ? 'Hide explorer' : 'Show explorer'}
                          aria-label={showCodeExplorer ? 'Hide explorer' : 'Show explorer'}
                          aria-pressed={showCodeExplorer}
                          style={{
                            flex: '0 0 auto', width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center',
                            border: 'none', borderRight: '1px solid var(--border)', background: showCodeExplorer ? 'var(--accent)' : 'transparent',
                            color: showCodeExplorer ? '#fff' : 'var(--text3)', cursor: 'pointer',
                          }}
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" ry="2" /><line x1="9" y1="3" x2="9" y2="21" /></svg>
                        </button>
                      )}
                      {openFiles.map((file) => (
                        <div
                          key={file.id}
                          onClick={() => onOpenCodeFile(file.id)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setFileMenu({ x: e.clientX, y: e.clientY, fileId: file.id });
                          }}
                          className={`group transition-all duration-200 ${activeCodeFileId === file.id ? '' : 'hover:bg-[rgba(255,255,255,0.03)]'}`}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 7,
                            padding: '8px 16px',
                            fontSize: 11,
                            cursor: 'pointer',
                            background: activeCodeFileId === file.id ? (theme === 'light' ? '#f8fafc' : '#070b14') : (theme === 'light' ? '#e6e7eb' : '#0d1525'),
                            borderRight: theme === 'light' ? '1px solid #cbd5e1' : '1px solid #1e2d47',
                            borderBottom: activeCodeFileId === file.id ? `2px solid ${theme === 'light' ? '#0284c7' : '#00d4ff'}` : '2px solid transparent',
                            color: activeCodeFileId === file.id ? (theme === 'light' ? '#0f172a' : '#e8edf5') : (theme === 'light' ? '#64748b' : '#4d6380'),
                            fontFamily: 'JetBrains Mono, monospace',
                            whiteSpace: 'nowrap',
                            userSelect: 'none',
                            fontWeight: activeCodeFileId === file.id ? 600 : 400,
                            textDecoration: String(file.name || '').toLowerCase().endsWith(DISABLED_FILE_SUFFIX) ? 'line-through' : 'none',
                            opacity: activeCodeFileId === file.id ? 1 : (String(file.name || '').toLowerCase().endsWith(DISABLED_FILE_SUFFIX) ? 0.6 : 0.85),
                          }}
                        >
                          <span>{file.name}{file.dirty ? ' *' : ''}</span>
                          <button
                            onClick={(e) => { e.stopPropagation(); onCloseCodeTab(file.id); }}
                            style={{
                              border: '1px solid transparent',
                              background: 'transparent',
                              color: 'var(--text3)',
                              cursor: 'pointer',
                              padding: 3,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              borderRadius: '4px',
                              transition: 'all 0.1s ease-in-out'
                            }}
                            className="hover:bg-[rgba(255,68,68,0.15)] hover:text-[var(--red)] hover:border-[rgba(255,68,68,0.3)] active:scale-90"
                            title="Close tab"
                          >
                            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M18 6L6 18M6 6l12 12" />
                            </svg>
                          </button>
                        </div>
                      ))}
                    </div>

                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        flexDirection: 'column',
                        overflow: 'hidden',
                        position: 'relative',
                        minHeight: 0,
                      }}
                    >
                      {(() => {
                        if (!activeFile || !boardComponentMap) return null;
                        const pathParts = activeFile.path.split('/');
                        if (pathParts.length < 3 || pathParts[0] !== 'project') return null;

                        const boardId = pathParts[1];
                        const boardComp = boardComponentMap.get(boardId);
                        if (!boardComp || !boardComp.attrs?.useUploadedFirmware) return null;

                        const firmwareName = boardComp.attrs.firmwareArtifactName || 'custom binary';

                        return (
                          <div className="bg-[var(--accent)]/5 border-b border-[var(--accent)]/20 px-4 py-2.5 flex items-center justify-between gap-3 shrink-0 animate-in slide-in-from-top-2 duration-300">
                            <div className="flex items-center gap-2.5 text-[11px] text-[var(--accent)] font-semibold">
                              <div className="bg-[var(--accent)]/20 p-1 rounded-md">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
                              </div>
                              <span className="tracking-tight">Override Active: <strong className="text-[var(--text)] uppercase opacity-80">{boardId}</strong> is using <strong>{firmwareName}</strong></span>
                            </div>
                            <Btn
                              onClick={() => onToggleBoardFirmwareSource?.(boardId, false)}
                              color="var(--accent)"
                            >
                              <span className="text-[10px] font-bold px-1">Switch to Code</span>
                            </Btn>
                          </div>
                        );
                      })()}
                      {(() => {
                        if (!activeFile || !boardComponentMap) return null;
                        const pathParts = activeFile.path.split('/');
                        if (pathParts.length < 3 || pathParts[0] !== 'project') return null;

                        const boardId = pathParts[1];
                        const boardComp = boardComponentMap.get(boardId);
                        if (!boardComp) return null;

                        const kind = serialBoardKinds?.[boardId] || '';
                        const isPythonCapable = /(esp32|rp2040|pico)/i.test(kind) || /(esp32|rp2040|pico)/i.test(boardComp.type);
                        if (!isPythonCapable) return null;

                        const currentEnv = String(boardComp.attrs?.env || 'native').toLowerCase();
                        const isMicroPython = currentEnv === 'micropython' || currentEnv === 'py';

                        return (
                          <div style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '4px 14px',
                            fontSize: '11px',
                            background: theme === 'light' ? '#f1f5f9' : '#0b1320',
                            borderBottom: theme === 'light' ? '1px solid #e2e8f0' : '1px solid #1a273b',
                            color: 'var(--text2)',
                            gap: 8,
                          }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span style={{ fontWeight: 600, color: 'var(--text)' }}>Board Target:</span>
                              <span style={{ opacity: 0.8, fontFamily: 'monospace' }}>{boardComp.type}</span>
                            </div>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              <span style={{ fontSize: '10px', opacity: 0.7, marginRight: 2 }}>Runtime:</span>
                              <div style={{ display: 'inline-flex', borderRadius: 4, padding: 2, background: theme === 'light' ? '#e2e8f0' : '#142033', border: '1px solid var(--border)', gap: 2 }}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (updateComponentAttr) updateComponentAttr(boardId, 'env', 'native');
                                    const inoFile = (projectFiles || []).find(
                                      (f) => f && f.kind === 'code' && String(f.path || '').startsWith(`project/${boardId}/`) && String(f.name || '').toLowerCase().endsWith('.ino')
                                    );
                                    if (inoFile && onOpenCodeFile) {
                                      onOpenCodeFile(inoFile.id);
                                      if (setCode && typeof inoFile.content === 'string') setCode(inoFile.content);
                                    }
                                  }}
                                  style={{
                                    padding: '2px 8px',
                                    fontSize: '10px',
                                    fontWeight: !isMicroPython ? 700 : 400,
                                    borderRadius: 3,
                                    border: 'none',
                                    cursor: 'pointer',
                                    background: !isMicroPython ? 'var(--accent)' : 'transparent',
                                    color: !isMicroPython ? '#fff' : 'var(--text3)',
                                    transition: 'all 0.15s ease',
                                  }}
                                  title="Run with Arduino C++ compiler"
                                >
                                  C++ (Arduino)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (updateComponentAttr) updateComponentAttr(boardId, 'env', 'micropython');
                                    const pyPath = `project/${boardId}/main.py`;
                                    const store = useEditorStore.getState();
                                    const existingPy = (store.projectFiles || []).find(f => f.id === pyPath || f.path === pyPath);
                                    const generatedPy = blocklyPythonRef?.current || '';
                                    if (!existingPy) {
                                      if (generatedPy.trim()) {
                                        store.setProjectFiles((prev) => [
                                          ...(prev || []),
                                          {
                                            id: pyPath,
                                            path: pyPath,
                                            name: 'main.py',
                                            kind: 'code',
                                            boardId,
                                            boardKind: kind,
                                            content: generatedPy,
                                            dirty: true,
                                          },
                                        ]);
                                      } else if (onCreateCodeFile) {
                                        onCreateCodeFile('main.py', true, `project/${boardId}`);
                                      }
                                    } else if (generatedPy.trim()) {
                                      store.setFileContent(existingPy.id, generatedPy);
                                    }
                                    if (onOpenCodeFile) onOpenCodeFile(pyPath);
                                    if (generatedPy.trim() && setCode) setCode(generatedPy);
                                  }}
                                  style={{
                                    padding: '2px 8px',
                                    fontSize: '10px',
                                    fontWeight: isMicroPython ? 700 : 400,
                                    borderRadius: 3,
                                    border: 'none',
                                    cursor: 'pointer',
                                    background: isMicroPython ? '#10b981' : 'transparent',
                                    color: isMicroPython ? '#fff' : 'var(--text3)',
                                    transition: 'all 0.15s ease',
                                  }}
                                  title="Run with MicroPython (Python) runtime"
                                >
                                  Python (MicroPython)
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                      <RightPanelEditor
                        theme={theme}
                        editorLanguage={editorLanguage}
                        editorOptions={editorOptions}
                        activeCodeFileId={activeCodeFileId}
                        compareWithId={compareWithId}
                        projectFiles={projectFiles}
                        onSaveCodeFile={onSaveCodeFile}
                        editingDisabled={editingDisabled}
                        isDragging={isDragging}
                      />
                    </div>
                  </div>

                    {/* Component Creator designer — shown while a file under
                        project/components/<type>/ is active. */}
                    {activeFile && /^project\/components\/[^/]+\//.test(activeFile.path || activeFile.id || '') && (
                      <Suspense fallback={<div style={{ width: 380, flexShrink: 1, minWidth: 280, maxWidth: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', borderLeft: '1px solid var(--border)', background: 'var(--bg2)', color: 'var(--text3)', fontSize: 12 }}>Loading designer…</div>}>
                        <ComponentCreatorPanel
                          projectFiles={projectFiles}
                          activeCodeFileId={activeCodeFileId}
                          components={components}
                          selectedId={selected}
                          onApplyComponent={onApplyCreatorComponent}
                          onPlaceCreatorComponent={onPlaceCreatorComponent}
                          appendConsoleEntry={appendConsoleEntry}
                        />
                      </Suspense>
                    )}
                </div>

                {fileMenu && (() => {
                  const theFile = (projectFiles || []).find(f => f.id === fileMenu.fileId);
                  const fileName = theFile?.name || 'File';
                  const isCodeFile = theFile?.kind === 'code';
                  const isDisabledFile = String(theFile?.name || '').toLowerCase().endsWith(DISABLED_FILE_SUFFIX);
                  return (
                    <div
                      className="canvas-menu"
                      onMouseLeave={() => setFileMenu(null)}
                      style={{
                        position: 'fixed',
                        left: fileMenu.x,
                        top: fileMenu.y,
                        zIndex: 9999,
                        background: theme === 'light' ? 'rgba(248, 250, 252, 0.8)' : 'rgba(13, 21, 37, 0.75)',
                        backdropFilter: 'blur(16px) saturate(1.4)',
                        WebkitBackdropFilter: 'blur(16px) saturate(1.4)',
                        border: theme === 'light' ? '1px solid rgba(203, 213, 225, 0.6)' : '1px solid rgba(30, 45, 71, 0.6)',
                        borderRadius: 12,
                        boxShadow: theme === 'light' ? '0 8px 32px rgba(0, 0, 0, 0.08)' : '0 10px 40px rgba(0,0,0,0.5)',
                        minWidth: 180,
                        padding: '5px',
                        animation: 'canvasMenuIn 0.18s cubic-bezier(0.34, 1.56, 0.64, 1)',
                        transformOrigin: 'top left',
                        fontFamily: "'Space Grotesk', sans-serif"
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div style={{ padding: '6px 12px 5px', fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', borderBottom: '1px solid var(--border)', background: 'rgba(255,255,255,0.02)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"></path><polyline points="13 2 13 9 20 9"></polyline></svg>
                        {fileName}
                      </div>

                      {[
                        ...(fileName.toLowerCase() === 'library.txt' && typeof onAutofillLibraryTxt === 'function' ? [{
                          label: 'Autofill from #includes',
                          icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1M5.6 18.4l2.1-2.1m8.6-8.6 2.1-2.1" /></svg>,
                          color: 'var(--accent)',
                          action: () => onAutofillLibraryTxt(theFile),
                        }] : []),
                        { label: 'Save', icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v13a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>, action: () => onSaveCodeFile(fileMenu.fileId) },
                        { label: 'Edit', icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" /></svg>, action: () => { onOpenCodeFile(fileMenu.fileId); if (setSelected) setSelected(null); } },
                        { label: 'Duplicate', icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>, action: () => onDuplicateCodeFile(fileMenu.fileId) },
                        ...(isCodeFile && typeof onToggleCodeFileDisabled === 'function' ? [{
                          label: isDisabledFile ? 'Enable file' : 'Disable file',
                          icon: isDisabledFile
                            ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
                            : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>,
                          action: () => onToggleCodeFileDisabled(fileMenu.fileId),
                        }] : []),
                        {
                          label: 'Rename',
                          icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>,
                          action: () => {
                            const next = window.prompt('Rename file to:', (projectFiles || []).find(f => f.id === fileMenu.fileId)?.name || '');
                            if (next) onRenameCodeFile(fileMenu.fileId, next);
                          }
                        },
                        {
                          label: 'Delete',
                          icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>,
                          color: 'var(--red)',
                          action: () => {
                            if (window.confirm('Delete this file?')) onDeleteCodeFile(fileMenu.fileId);
                          }
                        },
                        { label: 'Download', icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>, action: () => onDownloadCodeFile(fileMenu.fileId) },
                      ].map((item) => (
                        <button
                          key={item.label}
                          className="canvas-menu-item"
                          onClick={() => {
                            item.action();
                            setFileMenu(null);
                          }}
                          style={{
                            color: item.color || 'var(--text2)',
                          }}
                        >
                          {item.icon}
                          {item.label}
                        </button>
                      ))}
                    </div>
                  );
                })()}

                {folderMenu && (() => {
                  return (
                    <div
                      className="canvas-menu"
                      onMouseLeave={() => setFolderMenu(null)}
                      style={{
                        position: 'fixed',
                        left: folderMenu.x,
                        top: folderMenu.y,
                        zIndex: 9999,
                        background: theme === 'light' ? 'rgba(248, 250, 252, 0.8)' : 'rgba(13, 21, 37, 0.75)',
                        backdropFilter: 'blur(16px) saturate(1.4)',
                        WebkitBackdropFilter: 'blur(16px) saturate(1.4)',
                        border: theme === 'light' ? '1px solid rgba(203, 213, 225, 0.6)' : '1px solid rgba(30, 45, 71, 0.6)',
                        borderRadius: 12,
                        boxShadow: theme === 'light' ? '0 8px 32px rgba(0, 0, 0, 0.08)' : '0 10px 40px rgba(0,0,0,0.5)',
                        minWidth: 180,
                        padding: '5px',
                        animation: 'canvasMenuIn 0.18s cubic-bezier(0.34, 1.56, 0.64, 1)',
                        transformOrigin: 'top left',
                        fontFamily: "'Space Grotesk', sans-serif"
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div style={{ padding: '6px 12px 5px', fontSize: 11, fontWeight: 700, color: 'var(--text3)', textTransform: 'uppercase', borderBottom: '1px solid var(--border)', background: 'rgba(255,255,255,0.02)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
                        {folderMenu.boardId}
                      </div>

                      {(() => {
                        if (folderMenu.kind === 'component') {
                          const componentItems = [
                            {
                              label: 'Apply / Test',
                              icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>,
                              color: 'var(--accent)',
                              action: () => { onApplyCreatorComponent?.(folderMenu.componentFolder); },
                            },
                            {
                              label: 'Export ZIP',
                              icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>,
                              action: () => { onExportCreatorComponent?.(folderMenu.componentFolder); },
                            },
                            {
                              label: 'Delete folder',
                              icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>,
                              color: 'var(--red)',
                              // Shared handler owns the confirm + the full
                              // delete-everywhere cleanup (palette entry,
                              // registration, canvas instances + wires).
                              action: () => {
                                onDeleteCreatorComponent?.(folderMenu.componentFolder);
                              },
                            },
                          ];
                          return componentItems.map((item) => (
                            <button
                              key={item.label}
                              className="canvas-menu-item"
                              onClick={() => { item.action(); setFolderMenu(null); }}
                              style={{ color: item.color || 'var(--text2)' }}
                            >
                              {item.icon}
                              {item.label}
                            </button>
                          ));
                        }
                        const boardKind = serialBoardKinds?.[folderMenu.boardId] || 'arduino_uno';
                        const sourceMode = serialBoardSourceModes?.[folderMenu.boardId] || 'native';
                        const isPythonCapable = /(rp2040|esp32|pico)/i.test(boardKind) || /(rp2040|esp32|pico)/i.test(folderMenu.boardId);
                        const suggestedName = isPythonCapable
                          ? (sourceMode === 'micropython' ? 'main.py' : `${folderMenu.boardId}.ino`)
                          : `${folderMenu.boardId}.ino`;

                        const items = [
                          {
                            label: 'Add new file...',
                            icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="12" y1="18" x2="12" y2="12"></line><line x1="9" y1="15" x2="15" y2="15"></line></svg>,
                            action: () => {
                              const name = window.prompt('New file name:', suggestedName);
                              if (name) onCreateCodeFile(name, true, `project/${folderMenu.boardId}`);
                            }
                          },
                          ...(isPythonCapable ? [
                            {
                              label: 'New Python file (main.py)',
                              icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>,
                              action: () => {
                                onCreateCodeFile('main.py', true, `project/${folderMenu.boardId}`);
                                if (updateComponentAttr) updateComponentAttr(folderMenu.boardId, 'env', 'micropython');
                              }
                            },
                            {
                              label: `New C++ sketch (${folderMenu.boardId}.ino)`,
                              icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg>,
                              action: () => {
                                onCreateCodeFile(`${folderMenu.boardId}.ino`, true, `project/${folderMenu.boardId}`);
                                if (updateComponentAttr) updateComponentAttr(folderMenu.boardId, 'env', 'native');
                              }
                            }
                          ] : []),
                          {
                            label: 'Upload new file',
                            icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>,
                            action: () => {
                              if (onUploadCodeFile) onUploadCodeFile(`project/${folderMenu.boardId}`);
                            }
                          },
                        ];

                        return items.map((item) => (
                          <button
                            key={item.label}
                            className="canvas-menu-item"
                            onClick={() => {
                              item.action();
                              setFolderMenu(null);
                            }}
                            style={{
                              color: item.color || 'var(--text2)',
                            }}
                          >
                            {item.icon}
                            {item.label}
                          </button>
                        ));
                      })()}
                    </div>
                  );
                })()}
                {editingDisabled && (
                  <div style={{ position: 'absolute', top: 12, right: 12, zIndex: 5, background: 'rgba(15,23,42,0.92)', color: '#fff', border: '1px solid rgba(148,163,184,0.35)', borderRadius: 10, padding: '8px 10px', fontSize: 11, maxWidth: 220 }}>
                    {editingDisabledMessage}
                  </div>
                )}
              </div>
  );
});

// Perf: serial-tab panel (monitor + plotter). Memoized with a serial-aware
// comparator: re-renders on serialHistory identity change (new rows), but skips
// unrelated parent renders (canvas hover, inspector, dialogs).
const SerialTabPanel = React.memo(function SerialTabPanel(props) {
  const {
    serialViewMode,
    setSerialViewMode,
    serialBoardFilter,
    serialBaudRate,
    setSerialBaudRate,
    boardBaudRates,
    setBoardBaudRates,
    serialBaudOptions,
    isSerialSplit,
    serialSplitRatio,
    serialBoardFilter2,
    setSerialBoardFilter,
    setSerialBoardFilter2,
    setIsSerialSplit,
    boardPausedStates,
    setBoardPausedStates,
    boardAutoscrolls,
    setBoardAutoscrolls,
    setSerialHistory,
    clearSerialMonitor,
    serialBoardOptions,
    boardColors,
    serialBoardLabels,
    serialBoardKinds,
    serialHistory,
    serialOutputRef,
    serialOutputRef2,
    isRunning,
    boardInputs,
    setBoardInputs,
    sendSerialInput,
    hardwareConnected,
    boardLineEndings,
    setBoardLineEndings,
    serialLineEnding,
    theme,
    showAddChannel,
    setShowAddChannel,
    plotterPaused,
    setPlotterPaused,
    plotDataRef,
    plotBoundsRef,
    selectedPlotPins,
    setSelectedPlotPins,
    plotterTimeDiv,
    setPlotterTimeDiv,
    isPlotterVisible,
    serialPlotLabelsRef,
    onPointerDownSerialResize,
    onPointerMoveSerialResize,
    onPointerUpSerialResize,
    isSerialResizing,
    isCompactPanel = false,
  } = props;
  return (

              <div id="serial-container" data-tour-step="serial" style={{ display: 'flex', flexDirection: 'column', flex: 1, background: 'var(--bg)', overflow: 'hidden', position: 'relative' }}>
                {/* Topmost Header — compact phones get the same controls in the
                    tab bar row below instead of a second 48px header. */}
                {!isCompactPanel && <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 12px',
                  borderBottom: '1px solid var(--border)',
                  background: 'var(--bg2)',
                  height: 48,
                  flexShrink: 0
                }}>
                  {/* Reuse existing Monitor/Plotter slider style */}
                  <div style={{
                    position: 'relative',
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    width: 160,
                    height: 32,
                    borderRadius: 999,
                    border: '1px solid var(--border)',
                    background: 'var(--card)',
                    overflow: 'hidden',
                  }}>
                    <div style={{
                      position: 'absolute',
                      top: 1,
                      left: serialViewMode === 'monitor' ? 1 : '50%',
                      width: 'calc(50% - 2px)',
                      height: 28,
                      borderRadius: 999,
                      background: 'var(--accent)',
                      transition: 'left .2s cubic-bezier(0.4, 0, 0.2, 1)',
                      boxShadow: '0 2px 8px rgba(0,0,0,.2)',
                    }} />
                    {['monitor', 'plotter'].map((mode) => (
                      <button
                        key={mode}
                        data-tour-id={mode === 'plotter' ? 'plotter-view-btn' : 'monitor-view-btn'}
                        onClick={() => setSerialViewMode(mode)}
                        style={{
                          position: 'relative',
                          zIndex: 1,
                          border: 'none',
                          background: 'transparent',
                          color: serialViewMode === mode ? '#000' : 'var(--text2)',
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: 'pointer',
                          textTransform: 'capitalize',
                        }}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 11, color: 'var(--text3)', fontWeight: 600, textTransform: 'uppercase' }}>Baud</span>
                    <select
                      value={serialBoardFilter === 'all' ? serialBaudRate : (boardBaudRates[serialBoardFilter] || serialBaudRate)}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (serialBoardFilter === 'all') {
                          setSerialBaudRate(val);
                        } else {
                          setBoardBaudRates(prev => ({ ...prev, [serialBoardFilter]: val }));
                        }
                      }}
                      style={{
                        background: 'var(--card)',
                        border: '1px solid var(--border)',
                        color: 'var(--text2)',
                        borderRadius: 8,
                        padding: '4px 10px',
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: 'pointer',
                        outline: 'none'
                      }}
                    >
                      {(serialBaudOptions && serialBaudOptions.length ? serialBaudOptions : ['9600', '19200', '38400', '57600', '115200']).map((baud) => (
                        <option key={baud} value={baud} style={{ background: 'var(--bg2)', color: 'var(--text)' }}>{baud}</option>
                      ))}
                    </select>
                  </div>
                </div>}

                {isCompactPanel && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '6px 10px', borderBottom: '1px solid var(--border)', background: 'var(--bg2)', flexShrink: 0 }}>
                    <div style={{ display: 'flex', border: '1px solid var(--border)', borderRadius: 999, overflow: 'hidden' }} role="tablist" aria-label="Serial view">
                      {['monitor', 'plotter'].map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          role="tab"
                          aria-selected={serialViewMode === mode}
                          onClick={() => setSerialViewMode(mode)}
                          style={{
                            minHeight: 36, padding: '6px 14px', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, fontWeight: 650, textTransform: 'capitalize',
                            background: serialViewMode === mode ? 'var(--accent)' : 'var(--card)', color: serialViewMode === mode ? '#fff' : 'var(--text2)',
                          }}
                        >
                          {mode}
                        </button>
                      ))}
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text3)', fontWeight: 600 }}>
                      Baud
                      <select
                        aria-label="Baud rate"
                        value={serialBoardFilter === 'all' ? serialBaudRate : (boardBaudRates[serialBoardFilter] || serialBaudRate)}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (serialBoardFilter === 'all') setSerialBaudRate(val);
                          else setBoardBaudRates((prev) => ({ ...prev, [serialBoardFilter]: val }));
                        }}
                        style={{ background: 'var(--card)', border: '1px solid var(--border)', color: 'var(--text2)', borderRadius: 8, padding: '8px 10px', fontSize: 12, fontWeight: 600, minHeight: 40 }}
                      >
                        {(serialBaudOptions && serialBaudOptions.length ? serialBaudOptions : ['9600', '19200', '38400', '57600', '115200']).map((baud) => (
                          <option key={baud} value={baud}>{baud}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                )}

                {/* Main Serial Content */}
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                  {serialViewMode === 'monitor' ? (
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                      {/* Pane 1 */}
                      <div style={{
                        display: 'flex',
                        flexDirection: 'column',
                        height: isSerialSplit ? `${serialSplitRatio * 100}%` : '100%',
                        minHeight: isSerialSplit ? 100 : '100%',
                        overflow: 'hidden'
                      }}>
                        <SerialTabBar
                          activeBoard={serialBoardFilter}
                          otherActiveBoard={isSerialSplit ? serialBoardFilter2 : null}
                          setBoard={setSerialBoardFilter}
                          isPaused={boardPausedStates[serialBoardFilter] ?? false}
                          onTogglePause={() => setBoardPausedStates(p => ({ ...p, [serialBoardFilter]: !(p[serialBoardFilter] ?? false) }))}
                          autoscroll={boardAutoscrolls[serialBoardFilter] ?? true}
                          onToggleAutoscroll={(val) => setBoardAutoscrolls(p => ({ ...p, [serialBoardFilter]: val }))}
                          onClear={() => {
                            if (serialBoardFilter === 'all') clearSerialMonitor();
                            else {
                              // Drop queued (not yet flushed) chunks too, or they
                              // replay into the cleared board right after Clear.
                              const keep = serialHistory.filter(e => e.boardId !== serialBoardFilter);
                              clearSerialMonitor();
                              setSerialHistory(keep);
                            }
                          }}
                          onToggleSplit={() => setIsSerialSplit(!isSerialSplit)}
                          isSplit={isSerialSplit}
                          boardOptions={serialBoardOptions}
                          boardColors={boardColors}
                          boardLabels={serialBoardLabels}
                          boardKinds={serialBoardKinds}
                        />
                        <SerialOutputPane
                          boardId={serialBoardFilter}
                          history={serialHistory}
                          outputRef={serialOutputRef}
                          isPaused={boardPausedStates[serialBoardFilter] ?? false}
                          boardColors={boardColors}
                          isRunning={isRunning}
                        />
                        <SerialSendRow
                          boardId={serialBoardFilter}
                          input={boardInputs[serialBoardFilter] || ''}
                          setInput={(val) => setBoardInputs(p => ({ ...p, [serialBoardFilter]: val }))}
                          onSend={(id, text, ending, baud) => {
                            sendSerialInput(id, text, ending, baud);
                            setBoardInputs(p => ({ ...p, [id]: '' }));
                          }}
                          isRunning={isRunning}
                          hardwareConnected={hardwareConnected}
                          serialLineEnding={boardLineEndings[serialBoardFilter] || serialLineEnding}
                          setSerialLineEnding={(val) => setBoardLineEndings(p => ({ ...p, [serialBoardFilter]: val }))}
                          serialBaudRate={boardBaudRates[serialBoardFilter] || serialBaudRate}
                          setSerialBaudRate={(val) => setBoardBaudRates(p => ({ ...p, [serialBoardFilter]: val }))}
                          boardLabels={serialBoardLabels}
                          theme={theme}
                        />
                      </div>

                      {/* Resizer */}
                      {isSerialSplit && (
                        <div
                          onPointerDown={onPointerDownSerialResize}
                          onPointerMove={onPointerMoveSerialResize}
                          onPointerUp={onPointerUpSerialResize}
                          style={{
                            height: 6,
                            cursor: 'row-resize',
                            background: isSerialResizing ? 'var(--accent)' : 'var(--bg3)',
                            borderTop: '1px solid var(--border)',
                            borderBottom: '1px solid var(--border)',
                            zIndex: 10,
                            transition: 'background 0.2s',
                            pointerEvents: 'auto',
                            touchAction: 'none'
                          }}
                          className="hover:bg-[var(--accent)]"
                        />
                      )}

                      {/* Pane 2 */}
                      {isSerialSplit && (
                        <div style={{
                          display: 'flex',
                          flexDirection: 'column',
                          height: `${(1 - serialSplitRatio) * 100}%`,
                          minHeight: 100,
                          overflow: 'hidden'
                        }}>
                          <SerialTabBar
                            activeBoard={serialBoardFilter2}
                            otherActiveBoard={serialBoardFilter}
                            setBoard={setSerialBoardFilter2}
                            isPaused={boardPausedStates[serialBoardFilter2] ?? false}
                            onTogglePause={() => setBoardPausedStates(p => ({ ...p, [serialBoardFilter2]: !(p[serialBoardFilter2] ?? false) }))}
                            autoscroll={boardAutoscrolls[serialBoardFilter2] ?? true}
                            onToggleAutoscroll={(val) => setBoardAutoscrolls(p => ({ ...p, [serialBoardFilter2]: val }))}
                            onClear={() => {
                              if (serialBoardFilter2 === 'all') clearSerialMonitor();
                              else {
                                const keep = serialHistory.filter(e => e.boardId !== serialBoardFilter2);
                                clearSerialMonitor();
                                setSerialHistory(keep);
                              }
                            }}
                            onToggleSplit={() => setIsSerialSplit(false)}
                            isSplit={true}
                            boardOptions={serialBoardOptions}
                            boardColors={boardColors}
                            boardLabels={serialBoardLabels}
                            boardKinds={serialBoardKinds}
                          />
                          <SerialOutputPane
                            boardId={serialBoardFilter2}
                            history={serialHistory}
                            outputRef={serialOutputRef2}
                            isPaused={boardPausedStates[serialBoardFilter2] ?? false}
                            boardColors={boardColors}
                            isRunning={isRunning}
                          />
                          <SerialSendRow
                            boardId={serialBoardFilter2}
                            input={boardInputs[serialBoardFilter2] || ''}
                            setInput={(val) => setBoardInputs(p => ({ ...p, [serialBoardFilter2]: val }))}
                            onSend={(id, text, ending, baud) => {
                              sendSerialInput(id, text, ending, baud);
                              setBoardInputs(p => ({ ...p, [id]: '' }));
                            }}
                            isRunning={isRunning}
                            hardwareConnected={hardwareConnected}
                            serialLineEnding={boardLineEndings[serialBoardFilter2] || serialLineEnding}
                            setSerialLineEnding={(val) => setBoardLineEndings(p => ({ ...p, [serialBoardFilter2]: val }))}
                            serialBaudRate={boardBaudRates[serialBoardFilter2] || serialBaudRate}
                            setSerialBaudRate={(val) => setBoardBaudRates(p => ({ ...p, [serialBoardFilter2]: val }))}
                            boardLabels={serialBoardLabels}
                            theme={theme}
                          />
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Plotter Mode - Modernized with Per-Board Management */
                    <div data-tour-step="plotter" style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
                      <PlotterManager
                        showAddChannel={showAddChannel}
                        setShowAddChannel={setShowAddChannel}
                        plotterPaused={plotterPaused}
                        setPlotterPaused={setPlotterPaused}
                        plotDataRef={plotDataRef}
                        selectedPlotPins={selectedPlotPins}
                        setSelectedPlotPins={setSelectedPlotPins}
                        plotterTimeDiv={plotterTimeDiv}
                        setPlotterTimeDiv={setPlotterTimeDiv}
                        serialBoardOptions={serialBoardOptions}
                        serialBoardLabels={serialBoardLabels}
                        serialBoardKinds={serialBoardKinds}
                        boardColors={boardColors}
                        theme={theme}
                        isRunning={isRunning}
                        serialPlotLabelsRef={serialPlotLabelsRef}
                      />
                    </div>
                  )}
                </div>
              </div>
  );
});

const RightPanelInternal = React.forwardRef((props, ref) => {

  const {
    isPanelOpen, panelWidth, isDragging, onMouseDownResize, setIsPanelOpen,
    explorerWidth, isExplorerDragging, onMouseDownExplorerResize,
    validationErrors, showValidation, setShowValidation,
    healthScore = 100, applyFix,
    codeTab, setCodeTab, code, setCode,
    blocklyXml, setBlocklyXml, blocklyGeneratedCode, setBlocklyGeneratedCode, useBlocklyCode, setUseBlocklyCode,
    projectFiles, openCodeTabs, activeCodeFileId, showCodeExplorer,
    onToggleCodeExplorer, onOpenCodeFile, onCloseCodeTab,
    onSaveCodeFile, onUpdateCodeFileContent, onDuplicateCodeFile, onRenameCodeFile, onDeleteCodeFile, onDownloadCodeFile,
    onToggleCodeFileDisabled,
    onCreateCodeFile, onCreateCodeTab, onUploadCodeFile,
    libQuery, setLibQuery, handleSearchLibraries, isSearchingLib, libMessage, libInstalled, libResults, handleInstallLibrary, installingLib,
    serialPaused, setSerialPaused, isRunning, serialHistory, setSerialHistory, serialOutputRef, serialInput, setSerialInput, sendSerialInput, clearSerialMonitor,
    serialViewMode, setSerialViewMode, serialBoardFilter, setSerialBoardFilter, serialBoardOptions, serialBoardLabels, serialBoardKinds, serialBoardSourceModes, serialBaudRate, setSerialBaudRate, serialBaudOptions, serialLineEnding, setSerialLineEnding,
    hardwareConnected,
    plotterPaused, setPlotterPaused, plotDataRef, plotBoundsRef, selectedPlotPins, setSelectedPlotPins, serialPlotLabelsRef,
    showConnectionsPanel, wires, updateWireColor, deleteWire,
    components = [],
    selected, setSelected,
    blocklyDisabled, setBlocklyDisabled,
    boardComponentMap, updateComponentAttr, onToggleBoardFirmwareSource,
    onApplyCreatorComponent, onPlaceCreatorComponent, onExportCreatorComponent, onDeleteCreatorComponent, appendConsoleEntry,
    demoEditorMode = null,
    theme,
    projectName,
    editingDisabled = false,
    editingDisabledMessage = 'Editing is disabled.',
    showDebugPanel = true,
    boardLineEndings, setBoardLineEndings,
    boardAutoscrolls, setBoardAutoscrolls,
    boardBaudRates, setBoardBaudRates,
    boardPausedStates, setBoardPausedStates,
    boardInputs, setBoardInputs,
    isSerialSplit, setIsSerialSplit,
    serialSplitRatio, setSerialSplitRatio,
    serialBoardFilter2, setSerialBoardFilter2,
    plotterTimeDiv, setPlotterTimeDiv,
    isPlotterVisible = true,
    debugControls = null,
    isCompactPanel = false
  } = props;
  const blocklyPythonRef = React.useRef('');

  const [fileMenu, setFileMenu] = React.useState(null); // { x, y, fileId }
  const [folderMenu, setFolderMenu] = React.useState(null); // { x, y, boardId }

  const boardTypes = React.useMemo(
    () => Array.from((boardComponentMap || new Map()).values()).map((c) => String(c?.type || '').toLowerCase()),
    [boardComponentMap]
  );
  const [collapsedBoards, setCollapsedBoards] = React.useState({});
  const [serialSendTarget, setSerialSendTarget] = React.useState(
    serialBoardFilter && serialBoardFilter !== 'all' ? serialBoardFilter : 'all'
  );
  const [showSendTargetMenu, setShowSendTargetMenu] = React.useState(false);
  const [compareWithId, setCompareWithId] = React.useState(null); // ID of the file to compare with active file

  const asideRef = React.useRef(null);
  const explorerRef = React.useRef(null);

  React.useImperativeHandle(ref, () => ({
    get aside() { return asideRef.current; },
    get explorer() { return explorerRef.current; }
  }));

  const editorRef = React.useRef(null);

  const handleEditorMount = React.useCallback((editor, monaco) => {
    editorRef.current = editor;

    // Add Custom Commands to the Command Palette (F1)
    editor.addAction({
      id: 'openhw-save',
      label: 'OpenHW: Save Current File',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => onSaveCodeFile?.(activeCodeFileId)
    });

    editor.addAction({
      id: 'openhw-toggle-explorer',
      label: 'OpenHW: Toggle File Explorer Sidebar',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyB],
      run: () => onToggleCodeExplorer?.()
    });

    editor.addAction({
      id: 'openhw-compare-file',
      label: 'OpenHW: Compare with Another File...',
      run: () => {
        const otherFiles = (projectFiles || []).filter(f => f.id !== activeCodeFileId && f.kind === 'code');
        if (otherFiles.length === 0) {
          alert('No other files available to compare with.');
          return;
        }
        // Simple prompt for demonstration, in a real app you'd use a custom modal
        const choice = window.prompt('Enter the name of the file to compare with:\n' + otherFiles.map(f => f.name).join('\n'));
        const target = otherFiles.find(f => f.name === choice);
        if (target) setCompareWithId(target.id);
      }
    });


    // One-shot layout after mount to ensure correct initial sizing
    requestAnimationFrame(() => editor.layout());
  }, [activeCodeFileId, onSaveCodeFile, onToggleCodeExplorer, projectFiles]);

  // Single layout call when dragging ends — much cheaper than polling
  const prevDragging = React.useRef(false);
  React.useEffect(() => {
    const wasDragging = prevDragging.current;
    prevDragging.current = isDragging || isExplorerDragging;
    if (wasDragging && !(isDragging || isExplorerDragging) && editorRef.current) {
      // Defer to let the CSS transition finish before we measure
      requestAnimationFrame(() => {
        requestAnimationFrame(() => editorRef.current?.layout());
      });
    }
  });

  const [inoManualEditEnabled, setInoManualEditEnabled] = React.useState(false);

  const isActiveFileLibraryTxt = React.useMemo(() => {
    const activeFile = (projectFiles || []).find(f => f.id === activeCodeFileId);
    return activeFile ? activeFile.name === 'library.txt' : false;
  }, [activeCodeFileId, projectFiles]);

  const isActiveFileIno = React.useMemo(() => {
    const activeFile = (projectFiles || []).find(f => f.id === activeCodeFileId);
    return activeFile ? String(activeFile.name || '').toLowerCase().endsWith('.ino') : false;
  }, [activeCodeFileId, projectFiles]);

  const hasBlocksInCanvas = React.useMemo(() => {
    return Boolean(blocklyXml && blocklyXml.includes('<block'));
  }, [blocklyXml]);

  const isManualChangeDetected = React.useMemo(() => {
    if (!isActiveFileIno || !blocklyGeneratedCode || typeof code !== 'string') return false;
    return inoManualEditEnabled && code.trim() !== blocklyGeneratedCode.trim();
  }, [isActiveFileIno, blocklyGeneratedCode, code, inoManualEditEnabled]);

  // Stable options — never depends on drag state so editor never remounts during drag
  const editorOptions = React.useMemo(() => {
    const isReadOnly = Boolean(
      editingDisabled ||
      !activeCodeFileId ||
      activeCodeFileId === 'project/diagram.json' ||
      (demoEditorMode === 'blocks') ||
      (demoEditorMode !== 'code' && isActiveFileIno && hasBlocksInCanvas && !inoManualEditEnabled)
    );
    return {
      readOnly: isReadOnly,
      domReadOnly: isReadOnly,
      fontSize: 12,
      fontFamily: "'JetBrains Mono', monospace",
      minimap: { enabled: false },
      automaticLayout: true,
    scrollBeyondLastLine: false,
    lineNumbers: 'on',
    padding: { top: 14, bottom: 14 },
    renderWhitespace: 'none',
    tabSize: 2,
    bracketPairColorization: { enabled: true },
    guides: { indentation: true },
    wordWrap: 'on',
    folding: true,
    lineDecorationsWidth: 10,
    fixedOverflowWidgets: true,
    scrollbar: {
      vertical: 'auto',
      horizontal: 'auto',
      useShadows: false,
      verticalHasArrows: false,
      horizontalHasArrows: false,
    }
  };
}, [editingDisabled, activeCodeFileId, isActiveFileIno, hasBlocksInCanvas, inoManualEditEnabled, demoEditorMode]);

  const [isLibPanelOpen, setIsLibPanelOpen] = React.useState(false);

  React.useEffect(() => {
    const handleOpenLib = () => setIsLibPanelOpen(true);
    const handleCloseLib = () => setIsLibPanelOpen(false);
    window.addEventListener('open-library-panel', handleOpenLib);
    window.addEventListener('close-library-panel', handleCloseLib);
    return () => {
      window.removeEventListener('open-library-panel', handleOpenLib);
      window.removeEventListener('close-library-panel', handleCloseLib);
    };
  }, []);

  const addedLibraries = React.useMemo(() => {
    if (!isActiveFileLibraryTxt || typeof code !== 'string') return [];
    return code
      .split('\n')
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('#'))
      .map(line => {
        const parts = line.split('@');
        const name = parts[0].trim();
        const version = parts[1] ? parts[1].trim() : '';
        return { name, version, raw: line };
      });
  }, [code, isActiveFileLibraryTxt]);

  const [libMetadata, setLibMetadata] = React.useState({});

  React.useEffect(() => {
    if (!isActiveFileLibraryTxt || addedLibraries.length === 0) return;

    const missingNames = addedLibraries
      .map(lib => lib.name)
      .filter(name => !libMetadata[name.toLowerCase()]);

    if (missingNames.length === 0) return;

    let active = true;
    const loadMeta = async () => {
      try {
        const data = await fetchLibrariesInfo(missingNames);
        if (active && data) {
          setLibMetadata(prev => ({
            ...prev,
            ...data
          }));
        }
      } catch (err) {
        console.error('[RightPanel] Failed to fetch library info:', err);
      }
    };
    loadMeta();
    return () => {
      active = false;
    };
  }, [addedLibraries, isActiveFileLibraryTxt, libMetadata]);

  const isLibraryAdded = React.useCallback((libName) => {
    return addedLibraries.some(lib => lib.name.toLowerCase() === libName.toLowerCase());
  }, [addedLibraries]);

  const handleAddLibraryLocal = React.useCallback((lib) => {
    if (isLibraryAdded(lib.name)) return;
    const entry = lib.version ? `${lib.name}@${lib.version}` : lib.name;
    const currentLines = typeof code === 'string' ? code.split('\n') : [];
    const newLines = [...currentLines];
    if (newLines.length > 0 && newLines[newLines.length - 1].trim() !== '') {
      newLines.push(entry);
    } else if (newLines.length > 0 && newLines[newLines.length - 1].trim() === '') {
      newLines[newLines.length - 1] = entry;
    } else {
      newLines.push(entry);
    }
    setCode(newLines.join('\n'));
  }, [code, isLibraryAdded, setCode]);

  const handleRemoveLibraryLocal = React.useCallback((libName) => {
    const currentLines = typeof code === 'string' ? code.split('\n') : [];
    const newLines = currentLines.filter(line => {
      const parts = line.trim().split('@');
      const name = parts[0].trim();
      return name.toLowerCase() !== libName.toLowerCase();
    });
    setCode(newLines.join('\n'));
  }, [code, setCode]);

  const handleAutofillLibraryTxt = React.useCallback(async (targetFile) => {
    if (!targetFile) return;
    try {
      const index = await fetchLibraryIndex();
      const targetPath = String(targetFile.path || '');
      const lastSlash = targetPath.lastIndexOf('/');
      const dirPrefix = lastSlash >= 0 ? targetPath.slice(0, lastSlash + 1) : '';
      const isBoardScoped = dirPrefix.split('/').filter(Boolean).length >= 2;

      const codeSources = (projectFiles || [])
        .filter((f) => {
          if (!f || f.kind !== 'code') return false;
          if (String(f.name || '').toLowerCase().endsWith(DISABLED_FILE_SUFFIX)) return false;
          if (!isBoardScoped) return true;
          return String(f.path || '').startsWith(dirPrefix);
        })
        .map((f) => (f.id === activeCodeFileId ? code : f.content || ''));

      const currentLibContent = targetFile.id === activeCodeFileId ? code : (targetFile.content || '');
      const { nextContent, added } = computeLibraryAutofill(currentLibContent, codeSources, index);

      if (added.length > 0) {
        if (typeof onUpdateCodeFileContent === 'function') {
          onUpdateCodeFileContent(targetFile.id, nextContent);
        } else if (targetFile.id === activeCodeFileId) {
          setCode(nextContent);
        }
        onOpenCodeFile?.(targetFile.id);
        console.info(`[library.txt] Autofilled ${added.length} ${added.length === 1 ? 'library' : 'libraries'}: ${added.join(', ')}`);
      } else {
        console.info('[library.txt] All resolved #include libraries and dependencies are already present.');
      }
    } catch (err) {
      console.warn('[library.txt] Autofill failed:', err?.message || err);
    }
  }, [activeCodeFileId, code, onOpenCodeFile, onUpdateCodeFileContent, projectFiles, setCode]);

  React.useEffect(() => {
    if (!isActiveFileLibraryTxt) {
      setIsLibPanelOpen(false);
    }
  }, [isActiveFileLibraryTxt]);
  const [plotterPaused2, setPlotterPaused2] = React.useState(false);
  const [showAddChannel, setShowAddChannel] = React.useState(false);

  const sendMenuRef = React.useRef(null);
  const sendMenuRef2 = React.useRef(null);
  const serialOutputRef2 = React.useRef(null);

  const [isSerialResizing, setIsSerialResizing] = React.useState(false);

  React.useEffect(() => {
    if (isSerialSplit && !serialBoardFilter2) {
      const boards = (serialBoardOptions || []).filter(id => id !== 'all');
      if (boards.length > 1) {
        setSerialBoardFilter2(boards[1]);
      } else if (boards.length > 0) {
        setSerialBoardFilter2(boards[0]);
      }
    }
  }, [isSerialSplit, serialBoardOptions, serialBoardFilter2]);

  const onPointerDownSerialResize = React.useCallback((e) => {
    e.preventDefault();
    e.target.setPointerCapture(e.pointerId);
    setIsSerialResizing(true);
  }, []);

  const onPointerMoveSerialResize = React.useCallback((e) => {
    if (!isSerialResizing) return;
    const serialContainer = document.getElementById('serial-container');
    if (!serialContainer) return;

    const rect = serialContainer.getBoundingClientRect();
    const relativeY = e.clientY - rect.top;
    const ratio = relativeY / rect.height;

    // Snap-to-close logic
    if (ratio < 0.05) {
      setSerialBoardFilter(serialBoardFilter2);
      setIsSerialSplit(false);
      setIsSerialResizing(false);
      return;
    }
    if (ratio > 0.95) {
      setIsSerialSplit(false);
      setIsSerialResizing(false);
      return;
    }

    setSerialSplitRatio(Math.max(0.1, Math.min(0.9, ratio)));
  }, [isSerialResizing, serialBoardFilter2]);

  const onPointerUpSerialResize = React.useCallback((e) => {
    setIsSerialResizing(false);
  }, []);

  // ── Block Editor enable/disable toggle (persisted via props from SimulatorPage) ─
  const toggleBlocklyDisabled = React.useCallback(() => {
    if (!setBlocklyDisabled) return;
    const next = !blocklyDisabled;
    setBlocklyDisabled(next);
    try { localStorage.setItem('ohw_blockly_disabled', String(next)); } catch (_) { }
    if (next) {
      if (setUseBlocklyCode) setUseBlocklyCode(false);
      if (setCodeTab) setCodeTab('code');
    }
  }, [blocklyDisabled, setBlocklyDisabled, setUseBlocklyCode, setCodeTab]);

  React.useEffect(() => {
    if (blocklyDisabled) {
      if (setUseBlocklyCode) setUseBlocklyCode(false);
      if (setCodeTab) setCodeTab('code');
    }
  }, [blocklyDisabled, setUseBlocklyCode, setCodeTab]);


  React.useEffect(() => {
    const onWindowClick = () => {
      setFileMenu(null);
      setFolderMenu(null);
    };
    window.addEventListener('click', onWindowClick);
    return () => window.removeEventListener('click', onWindowClick);
  }, []);

  const projectRootFiles = React.useMemo(() => {
    return (projectFiles || [])
      .filter((f) => f.path.startsWith('project/') && f.path.split('/').length === 2)
      .filter((f) => f.id !== 'project/diagram.png')
      .sort((a, b) => a.path.localeCompare(b.path));
  }, [projectFiles]);

  const activeFileForVisibility = React.useMemo(() => {
    return (projectFiles || []).find((f) => f.id === activeCodeFileId) || null;
  }, [projectFiles, activeCodeFileId]);

  const projectComponentFiles = React.useMemo(() => {
    // Explorer visibility only: a creator folder shows while at least one
    // instance bound to it is on the canvas. Removing the last instance
    // hides the folder (clean Explorer) but does NOT delete its files —
    // projectFiles stays untouched, so re-placing from Custom restores the
    // folder exactly as left. A folder whose file is currently open also
    // stays visible so the editor never loses its context.
    const visibleFolders = new Set();
    for (const c of components || []) {
      if (c?.attrs?.creatorFolder) visibleFolders.add(c.attrs.creatorFolder);
    }
    if (activeFileForVisibility && String(activeFileForVisibility.path || activeFileForVisibility.id || '').startsWith('project/components/')) {
      const activeFolder = String(activeFileForVisibility.path || activeFileForVisibility.id).split('/')[2];
      if (activeFolder) visibleFolders.add(activeFolder);
    }
    const grouped = new Map();
    (projectFiles || [])
      .filter((f) => f.path.startsWith('project/components/') && f.path.split('/').length >= 4)
      .forEach((f) => {
        const folderType = f.path.split('/')[2];
        if (!visibleFolders.has(folderType)) return;
        if (!grouped.has(folderType)) grouped.set(folderType, []);
        grouped.get(folderType).push(f);
      });
    return [...grouped.keys()]
      .sort((a, b) => a.localeCompare(b))
      .map((folderType) => ({
        boardId: folderType,
        files: (grouped.get(folderType) || []).sort((a, b) => a.path.localeCompare(b.path)),
      }));
  }, [projectFiles, components, activeFileForVisibility]);

  const projectBoardFiles = React.useMemo(() => {
    const grouped = new Map();
    (projectFiles || [])
      .filter((f) => f.path.startsWith('project/') && !f.path.startsWith('project/components/') && f.path.split('/').length >= 3)
      .forEach((f) => {
        const boardId = f.path.split('/')[1];
        if (!grouped.has(boardId)) grouped.set(boardId, []);
        grouped.get(boardId).push(f);
      });

    const boardIds = new Set([
      ...Object.keys(serialBoardKinds || {}),
      ...grouped.keys(),
    ]);

    return [...boardIds]
      .sort((a, b) => a.localeCompare(b))
      .map((boardId) => ({
        boardId,
        files: (grouped.get(boardId) || []).sort((a, b) => a.path.localeCompare(b.path)),
      }));
  }, [projectFiles, serialBoardKinds]);

  const openFiles = React.useMemo(() => {
    const map = new Map((projectFiles || []).map((f) => [f.id, f]));
    return (openCodeTabs || []).map((id) => map.get(id)).filter(Boolean);
  }, [openCodeTabs, projectFiles]);

  const activeFile = React.useMemo(() => {
    return (projectFiles || []).find((f) => f.id === activeCodeFileId) || null;
  }, [projectFiles, activeCodeFileId]);

  const activeFileExt = React.useMemo(() => {
    const rawName = String(activeFile?.name || '').toLowerCase();
    const name = rawName.endsWith(DISABLED_FILE_SUFFIX)
      ? rawName.slice(0, -DISABLED_FILE_SUFFIX.length)
      : rawName;
    const idx = name.lastIndexOf('.');
    return idx >= 0 ? name.slice(idx) : '';
  }, [activeFile?.name]);

  const editorLanguage = React.useMemo(() => {
    if (activeFileExt === '.py') return 'python';
    if (activeFileExt === '.json') return 'json';
    if (activeFileExt === '.xml') return 'xml';
    if (activeFileExt === '.html' || activeFileExt === '.htm') return 'html';
    if (activeFileExt === '.css') return 'css';
    if (activeFileExt === '.ts' || activeFileExt === '.tsx' || activeFileExt === '.js' || activeFileExt === '.jsx' || activeFileExt === '.mts' || activeFileExt === '.cts') return 'typescript';
    if (activeFileExt === '.h' || activeFileExt === '.hpp' || activeFileExt === '.c' || activeFileExt === '.cpp' || activeFileExt === '.ino') return 'cpp';
    return 'cpp';
  }, [activeFileExt]);

  const highlightCode = React.useCallback((value) => {
    const text = value || '';
    if (editorLanguage === 'python' && Prism.languages.python) return Prism.highlight(text, Prism.languages.python, 'python');
    if (editorLanguage === 'json' && Prism.languages.json) return Prism.highlight(text, Prism.languages.json, 'json');
    if (editorLanguage === 'markup' && Prism.languages.markup) return Prism.highlight(text, Prism.languages.markup, 'markup');
    if (editorLanguage === 'html' && Prism.languages.markup) return Prism.highlight(text, Prism.languages.markup, 'markup');
    if (editorLanguage === 'typescript' && (Prism.languages.typescript || Prism.languages.javascript)) {
      const grammar = Prism.languages.typescript || Prism.languages.javascript;
      return Prism.highlight(text, grammar, 'typescript');
    }
    if (editorLanguage === 'cpp' && Prism.languages.cpp) return Prism.highlight(text, Prism.languages.cpp, 'cpp');
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }, [editorLanguage]);

  // Perf: memoize board-filtered histories so every 100ms serial flush does
  // not re-filter 2000 entries for BOTH panes on every parent re-render.
  const filteredSerialHistory = React.useMemo(
    () => (serialBoardFilter === 'all'
      ? serialHistory
      : serialHistory.filter((entry) => entry.boardId === serialBoardFilter)),
    [serialHistory, serialBoardFilter],
  );

  const filteredSerialHistory2 = React.useMemo(
    () => (serialBoardFilter2 === 'all'
      ? serialHistory
      : serialHistory.filter((entry) => entry.boardId === serialBoardFilter2)),
    [serialHistory, serialBoardFilter2],
  );

  // Perf: sticky, rAF-throttled autoscroll. The old code assigned
  // scrollTop = scrollHeight synchronously on every serialHistory change,
  // forcing a sync layout 10x/s. Now: only when the user is already near the
  // bottom (<48px), and at most once per animation frame.
  const scrollRafRef = React.useRef(0);
  const scrollRafRef2 = React.useRef(0);
  React.useEffect(() => () => {
    cancelAnimationFrame(scrollRafRef.current);
    cancelAnimationFrame(scrollRafRef2.current);
  }, []);
  React.useEffect(() => {
    const autoscroll = boardAutoscrolls[serialBoardFilter] ?? true;
    const isPaused = boardPausedStates[serialBoardFilter] ?? false;
    const el = serialOutputRef.current;
    if (!autoscroll || isPaused || !el) return;
    cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(() => {
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      if (nearBottom) el.scrollTop = el.scrollHeight;
    });
  }, [filteredSerialHistory, serialBoardFilter, boardAutoscrolls, boardPausedStates]);

  React.useEffect(() => {
    const autoscroll = boardAutoscrolls[serialBoardFilter2] ?? true;
    const isPaused = boardPausedStates[serialBoardFilter2] ?? false;
    const el = serialOutputRef2.current;
    if (!autoscroll || isPaused || !el) return;
    cancelAnimationFrame(scrollRafRef2.current);
    scrollRafRef2.current = requestAnimationFrame(() => {
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      if (nearBottom) el.scrollTop = el.scrollHeight;
    });
  }, [filteredSerialHistory2, serialBoardFilter2, boardAutoscrolls, boardPausedStates]);

  const boardColors = React.useMemo(() => getBoardColors(serialBoardOptions), [serialBoardOptions]);

  React.useEffect(() => {
    if (!serialBoardOptions?.length) {
      setSerialSendTarget('all');
      return;
    }
    if (!serialBoardOptions.includes(serialSendTarget)) {
      setSerialSendTarget(serialBoardOptions.includes('all') ? 'all' : serialBoardOptions[0]);
    }
  }, [serialBoardOptions, serialSendTarget]);

  React.useEffect(() => {
    if (serialBoardFilter === 'all') {
      setSerialSendTarget('all');
      return;
    }
    setSerialSendTarget(serialBoardFilter);
    setShowSendTargetMenu(false);
  }, [serialBoardFilter]);

  React.useEffect(() => {
    const onDocMouseDown = (event) => {
      if (!showSendTargetMenu) return;
      if (sendMenuRef.current && sendMenuRef.current.contains(event.target)) return;
      setShowSendTargetMenu(false);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [showSendTargetMenu]);

  const UNO_BASE_PINS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5'];
  const PICO_BASE_PINS = Array.from({ length: 29 }, (_, idx) => `GP${idx}`);
  const getBasePinsForKind = (kind) => (kind === 'rp2040' ? PICO_BASE_PINS : UNO_BASE_PINS);

  const activeKinds = React.useMemo(() => {
    if (serialBoardFilter && serialBoardFilter !== 'all') {
      return [serialBoardKinds?.[serialBoardFilter] || 'arduino_uno'];
    }
    const kinds = new Set();
    (serialBoardOptions || []).forEach((id) => {
      if (id === 'all') return;
      kinds.add(serialBoardKinds?.[id] || 'arduino_uno');
    });
    if (kinds.size === 0) kinds.add('arduino_uno');
    return Array.from(kinds);
  }, [serialBoardFilter, serialBoardOptions, serialBoardKinds]);

  const basePins = React.useMemo(() => {
    const allPins = new Set();
    activeKinds.forEach((kind) => {
      getBasePinsForKind(kind).forEach((pin) => allPins.add(pin));
    });
    return Array.from(allPins);
  }, [activeKinds]);

  const serialOnlyLabels = serialPlotLabelsRef.current.filter(l => !basePins.includes(l));
  const availablePins = [...basePins, ...serialOnlyLabels];

  return (
    <aside
      ref={asideRef}
      data-tour-step="ide"
      className="relative bg-[var(--bg2)] border-l border-[var(--border)] flex flex-col shrink-0 overflow-visible"
      style={{
        width: isDragging ? 'var(--panel-width)' : (isPanelOpen ? panelWidth : 0),
        transition: isDragging ? 'none' : 'width 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
        willChange: isDragging ? 'width' : 'auto',
        contain: isDragging ? 'size layout' : 'none',
        borderLeft: isPanelOpen ? undefined : 'none',
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {/* Drag Handle */}
      {isPanelOpen && !isCompactPanel && (
        <div
          onMouseDown={onMouseDownResize}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            width: 5,
            cursor: 'col-resize',
            zIndex: 10,
            background: 'transparent'
          }}
        />
      )}

      {/* Toggle Button — attached to left edge of panel.
          Hidden on compact: the bottom nav switches views instead, so the
          edge pill + its white line are just clutter there. */}
      {!isCompactPanel && (
      <button
        type="button"
        onClick={() => setIsPanelOpen(!isPanelOpen)}
        title={isPanelOpen ? 'Hide panel' : 'Show panel'}
        aria-label={isPanelOpen ? 'Hide panel' : 'Show panel'}
        style={{
          position: 'absolute',
          left: -20,
          top: '50%',
          transform: 'translateY(-50%)',
          height: 48,
          width: 20,
          background: 'var(--card)',
          border: '1px solid var(--border)',
          borderRight: 'none',
          borderRadius: '8px 0 0 8px',
          color: 'var(--text3)',
          cursor: 'pointer',
          zIndex: 30,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: '-2px 0 8px rgba(0,0,0,0.2)',
        }}
      >
        {isPanelOpen ? (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M9 18l6-6-6-6" />
          </svg>
        ) : (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M15 18l-6-6 6-6" />
          </svg>
        )}
      </button>
      )}

      {isPanelOpen && (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden', paddingLeft: 12 }}>
          {/* Validation panel */}
          {validationErrors.length > 0 && showValidation && (
            <div className="bg-[var(--bg3)] border-b border-[var(--border)] shrink-0">
              <div className="flex items-center justify-between px-3 py-2 text-xs font-bold text-[var(--orange)]">
                <div className="flex items-center gap-2">
                  <div style={{
                    width: 40, height: 4, borderRadius: 2, background: 'rgba(255,255,255,0.1)', overflow: 'hidden'
                  }}>
                    <div style={{
                      width: `${healthScore}%`, height: '100%',
                      background: healthScore > 80 ? 'var(--green)' : healthScore > 50 ? 'var(--orange)' : 'var(--red)',
                      transition: 'width 0.5s ease-out'
                    }} />
                  </div>
                  <span>Project Health: {healthScore}%</span>
                </div>
                <button className="bg-transparent border-none text-[var(--text3)] cursor-pointer text-sm font-inherit" onClick={() => setShowValidation(false)}>✕</button>
              </div>
              <div style={{ maxHeight: '170px', overflowY: 'auto' }} className="panel-scroll">
                {validationErrors.map((err, i) => {
                  const isError = err.severity === 'error' || err.type === 'error';
                  const confidence = err.confidence ? `${Math.round(err.confidence * 100)}%` : 'unknown';
                  return (
                    <div key={i} className="px-3 py-2 text-xs border-l-4 mb-0.5 leading-relaxed group relative" style={{
                      borderLeftColor: isError ? 'var(--red)' : 'var(--orange)',
                      background: 'rgba(0,0,0,0.1)'
                    }}>
                      <div className="flex justify-between items-start gap-2">
                        <div className="flex-1">
                          <span style={{ color: isError ? 'var(--red)' : 'var(--orange)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                            {isError ? (
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                                <circle cx="12" cy="12" r="10" />
                                <line x1="12" y1="8" x2="12" y2="12" />
                                <line x1="12" y1="16" x2="12.01" y2="16" />
                              </svg>
                            ) : (
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                                <line x1="12" y1="9" x2="12" y2="13" />
                                <line x1="12" y1="17" x2="12.01" y2="17" />
                              </svg>
                            )}
                            <span>{err.message}</span>
                          </span>
                          {err.remediation && (
                            <div style={{ fontSize: '10px', color: 'var(--text3)', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '5px' }}>
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                                <path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .6 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
                                <line x1="9" y1="18" x2="15" y2="18" />
                                <line x1="10" y1="22" x2="14" y2="22" />
                              </svg>
                              <span>{err.remediation}</span>
                            </div>
                          )}
                          {err.details?.rootCauseGroup && (
                            <div style={{ fontSize: '9px', color: 'var(--text4)', marginTop: '2px' }}>
                              Root cause: {err.details.rootCauseGroup}
                            </div>
                          )}
                        </div>
                        {err.remediation && applyFix && (
                          <div className="shrink-0 flex gap-1">
                            <button
                              onClick={() => applyFix(err)}
                              className="bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-black font-bold px-2 py-0.5 rounded text-[10px] flex items-center gap-1 transition-all"
                              title={`Fix with ${confidence} confidence`}
                            >
                              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
                                <path d="m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.21 1.21 0 0 0 1.72 0L21.64 5.36a1.21 1.21 0 0 0 0-1.72Z" />
                                <path d="m14 7 3 3" />
                                <path d="M5 6v4" />
                                <path d="M19 14v4" />
                                <path d="M10 2v2" />
                                <path d="M7 8H3" />
                                <path d="M21 16h-4" />
                                <path d="M11 3H9" />
                              </svg>
                              <span>FIX</span>
                              <span style={{ fontSize: '8px', opacity: 0.7 }}>({confidence})</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Wires list */}
          {showConnectionsPanel && (
            <div className="bg-[var(--bg3)] border-b border-[var(--border)] max-h-[140px] overflow-y-auto shrink-0 panel-scroll" >
              <div className="text-[11px] font-bold text-[var(--text3)] uppercase tracking-widest px-3 pt-2 pb-1">Connections ({wires.length})</div>
              {wires.length === 0 ? (
                <div style={{ padding: '12px 12px 16px', fontSize: 12, color: 'var(--text3)' }}>
                  No wires connected.
                </div>
              ) : (
                wires.map(w => (
                  <div key={w.id} className="flex items-center gap-2 px-3 py-1 border-b border-[var(--border)]">
                    <input
                      type="color"
                      value={w.color}
                      onChange={e => updateWireColor(w.id, e.target.value)}
                      style={{ width: 14, height: 14, padding: 0, border: 'none', cursor: 'pointer', background: 'transparent' }}
                      title="Change wire color"
                    />
                    <span style={{ flex: 1, fontSize: 10, color: 'var(--text2)', fontFamily: 'JetBrains Mono, monospace', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {w.from} → {w.to}
                    </span>
                    <button className="bg-transparent border-none text-[var(--text3)] cursor-pointer text-xs font-inherit shrink-0" onClick={() => deleteWire(w.id)}>✕</button>
                  </div>
                ))
              )}
            </div>
          )}

          {/* Code editor */}
          <div className="flex-1 flex flex-col overflow-hidden">
            <div style={{
              display: isCompactPanel ? 'none' : 'flex',
              alignItems: 'center',
              borderBottom: '1px solid var(--border)',
              background: 'var(--bg2)',
              padding: '0 12px',
              height: 44,
              flexShrink: 0,
              gap: 8
            }}>
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}>
                {onToggleCodeExplorer && (
                  <button
                    onClick={onToggleCodeExplorer}
                    title={showCodeExplorer ? 'Hide explorer' : 'Show explorer'}
                    className="group"
                    style={{
                      padding: isCompactPanel ? "10px 12px" : "6px 10px",
                      minWidth: isCompactPanel ? 44 : undefined,
                      minHeight: isCompactPanel ? 44 : undefined,
                      background: showCodeExplorer ? 'rgba(0,255,255,0.08)' : 'transparent',
                      border: `1px solid ${showCodeExplorer ? 'var(--accent)' : 'transparent'}`,
                      borderRadius: '6px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      cursor: 'pointer',
                      color: showCodeExplorer ? 'var(--accent)' : 'var(--text3)',
                      fontSize: 12,
                      fontWeight: 600,
                      whiteSpace: 'nowrap'
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: showCodeExplorer ? 1 : 0.7 }}>
                      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                      <line x1="9" y1="3" x2="9" y2="21" />
                    </svg>
                    <span>Explorer</span>
                  </button>
                )}
                <div style={{ height: 20, minWidth: 1, background: 'var(--border)', margin: '0 4px' }} />
              </div>

              <div style={{
                display: isCompactPanel ? 'none' : 'flex',
                flex: 1,
                gap: 4,
                background: 'rgba(0,0,0,0.15)',
                padding: '3px',
                borderRadius: '8px',
                border: '1px solid var(--border)',
                position: 'relative',
                overflow: 'hidden'
              }}>
                {/* Sliding indicator */}
                {(() => {
                  const visibleTabs = [
                    { id: 'code', label: 'Code', icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" /></svg> },
                    { id: 'block', label: 'Blocks', icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" /><polyline points="3.27 6.96 12 12.01 20.73 6.96" /><line x1="12" y1="22.08" x2="12" y2="12" /></svg> },
                    { id: 'serial', label: 'Serial', icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" /></svg> },
                    ...(showDebugPanel ? [{ id: 'debug', label: 'Debug', icon: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3" /><path d="M2 12h3M19 12h3M12 2v3M12 19v3" /></svg> }] : []),
                  ];
                  return (
                    <>
                      {visibleTabs.map(({ id, label, icon }) => (
                  <button
                    key={id}
                    data-tour-id={`tab-${id}`}
                    title={label}
                    aria-label={label}
                    aria-selected={codeTab === id}
                    onClick={() => setCodeTab(id)}
                    className="group"
                    style={{
                      flex: '1 1 0',
                      width: `calc((100% - 6px - ${(visibleTabs.length - 1) * 4}px) / ${visibleTabs.length})`,
                      padding: '6px 12px',
                      borderRadius: '6px',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                      border: 'none',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                      transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                      color: codeTab === id ? '#fff' : 'var(--text3)',
                      background: codeTab === id ? 'var(--accent)' : 'transparent',
                      boxShadow: 'none',
                      fontFamily: 'inherit',
                      minWidth: 36,
                      minHeight: 36,
                      zIndex: 1,
                      position: 'relative'
                    }}
                  >
                    <span style={{ opacity: codeTab === id ? 1 : 0.7, flexShrink: 0, display: 'flex' }}>{icon}</span>
                    <span style={{
                      display: 'inline-block',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap'
                    }}>{label}</span>
                  </button>
                      ))}
                    </>
                  );
                })()}
              </div>
            </div>
                        {codeTab === 'code' && (
              <CodeTabPanel
                showCodeExplorer={showCodeExplorer}
                explorerRef={explorerRef}
                isExplorerDragging={isExplorerDragging}
                explorerWidth={explorerWidth}
                theme={theme}
                projectName={projectName}
                projectRootFiles={projectRootFiles}
                projectBoardFiles={projectBoardFiles}
                projectComponentFiles={projectComponentFiles}
                onApplyCreatorComponent={onApplyCreatorComponent}
                onPlaceCreatorComponent={onPlaceCreatorComponent}
                onExportCreatorComponent={onExportCreatorComponent}
                onDeleteCreatorComponent={onDeleteCreatorComponent}
                appendConsoleEntry={appendConsoleEntry}
                activeCodeFileId={activeCodeFileId}
                components={components}
                selected={selected}
                setSelected={setSelected}
                onOpenCodeFile={onOpenCodeFile}
                setCodeTab={setCodeTab}
                onCreateCodeFile={onCreateCodeFile}
                onSaveCodeFile={onSaveCodeFile}
                onAutofillLibraryTxt={handleAutofillLibraryTxt}
                setFileMenu={setFileMenu}
                setFolderMenu={setFolderMenu}
                collapsedBoards={collapsedBoards}
                setCollapsedBoards={setCollapsedBoards}
                boardColors={boardColors}
                isActiveFileLibraryTxt={isActiveFileLibraryTxt}
                isActiveFileIno={isActiveFileIno}
                hasBlocksInCanvas={hasBlocksInCanvas}
                isLibPanelOpen={isLibPanelOpen}
                setIsLibPanelOpen={setIsLibPanelOpen}
                inoManualEditEnabled={inoManualEditEnabled}
                setInoManualEditEnabled={setInoManualEditEnabled}
                onMouseDownExplorerResize={onMouseDownExplorerResize}
                libQuery={libQuery}
                setLibQuery={setLibQuery}
                handleSearchLibraries={handleSearchLibraries}
                isSearchingLib={isSearchingLib}
                libMessage={libMessage}
                libResults={libResults}
                isLibraryAdded={isLibraryAdded}
                handleRemoveLibraryLocal={handleRemoveLibraryLocal}
                handleAddLibraryLocal={handleAddLibraryLocal}
                libInstalled={libInstalled}
                installingLib={installingLib}
                handleInstallLibrary={handleInstallLibrary}
                panelWidth={panelWidth}
                isCompactPanel={isCompactPanel}
                editorLanguage={editorLanguage}
                editorOptions={editorOptions}
                activeFile={activeFile}
                compareWithId={compareWithId}
                projectFiles={projectFiles}
                editingDisabled={editingDisabled}
                isDragging={isDragging}
                openFiles={openFiles}
                onCloseCodeTab={onCloseCodeTab}
                setCompareWithId={setCompareWithId}
                folderMenu={folderMenu}
                onCreateCodeTab={onCreateCodeTab}
                onUploadCodeFile={onUploadCodeFile}
                highlightCode={highlightCode}
                code={code}
                setCode={setCode}
                boardComponentMap={boardComponentMap}
                updateComponentAttr={updateComponentAttr}
                onToggleBoardFirmwareSource={onToggleBoardFirmwareSource}
                fileMenu={fileMenu}
                onRenameCodeFile={onRenameCodeFile}
                onDuplicateCodeFile={onDuplicateCodeFile}
                onDownloadCodeFile={onDownloadCodeFile}
                onDeleteCodeFile={onDeleteCodeFile}
                onToggleCodeFileDisabled={onToggleCodeFileDisabled}
                addedLibraries={addedLibraries}
                libMetadata={libMetadata}
                toggleBlocklyDisabled={toggleBlocklyDisabled}
                blocklyDisabled={blocklyDisabled}
                setBlocklyDisabled={setBlocklyDisabled}
                setUseBlocklyCode={setUseBlocklyCode}
                blocklyXml={blocklyXml}
                blocklyGeneratedCode={blocklyGeneratedCode}
                setBlocklyXml={setBlocklyXml}
                setBlocklyGeneratedCode={setBlocklyGeneratedCode}
                useBlocklyCode={useBlocklyCode}
                editingDisabledMessage={editingDisabledMessage}
                serialBoardKinds={serialBoardKinds}
                serialBoardSourceModes={serialBoardSourceModes}
                isManualChangeDetected={isManualChangeDetected}
                demoEditorMode={demoEditorMode}
                blocklyPythonRef={blocklyPythonRef}
              />
            )}
            {/* AI Agent lives in the standalone right drawer (SimulatorPage),
                toggled by the toolbar avatar — not the debug tab. */}
            {showDebugPanel && codeTab === 'debug' && debugControls && (
              <DebugPanel
                isRunning={isRunning}
                halted={debugControls.halted}
                snapshot={debugControls.snapshot}
                watchPins={debugControls.watchPins}
                pcBreakpoints={debugControls.pcBreakpoints}
                recordLog={debugControls.recordLog}
                replayDigest={debugControls.replayDigest}
                memView={debugControls.memView}
                stepCycles={debugControls.stepCycles}
                setStepCycles={debugControls.setStepCycles}
                isRecording={debugControls.isRecording}
                debugHalt={debugControls.debugHalt}
                debugResume={debugControls.debugResume}
                debugStep={debugControls.debugStep}
                debugWatchPin={debugControls.debugWatchPin}
                debugUnwatchPin={debugControls.debugUnwatchPin}
                debugAddPcBreakpoint={debugControls.debugAddPcBreakpoint}
                debugClearPcBreakpoints={debugControls.debugClearPcBreakpoints}
                debugReadMem={debugControls.debugReadMem}
                requestSnapshot={debugControls.requestSnapshot}
                startRecording={debugControls.startRecording}
                stopRecording={debugControls.stopRecording}
                clearRecording={debugControls.clearRecording}
                replayRecording={debugControls.replayRecording}
              />
            )}
            {codeTab === 'serial' && (
              <SerialTabPanel
                serialViewMode={serialViewMode}
                setSerialViewMode={setSerialViewMode}
                serialBoardFilter={serialBoardFilter}
                serialBaudRate={serialBaudRate}
                setSerialBaudRate={setSerialBaudRate}
                boardBaudRates={boardBaudRates}
                setBoardBaudRates={setBoardBaudRates}
                serialBaudOptions={serialBaudOptions}
                isSerialSplit={isSerialSplit}
                serialSplitRatio={serialSplitRatio}
                serialBoardFilter2={serialBoardFilter2}
                setSerialBoardFilter={setSerialBoardFilter}
                setSerialBoardFilter2={setSerialBoardFilter2}
                setIsSerialSplit={setIsSerialSplit}
                boardPausedStates={boardPausedStates}
                setBoardPausedStates={setBoardPausedStates}
                boardAutoscrolls={boardAutoscrolls}
                setBoardAutoscrolls={setBoardAutoscrolls}
                setSerialHistory={setSerialHistory}
                clearSerialMonitor={clearSerialMonitor}
                serialBoardOptions={serialBoardOptions}
                boardColors={boardColors}
                serialBoardLabels={serialBoardLabels}
                serialBoardKinds={serialBoardKinds}
                serialHistory={serialHistory}
                serialOutputRef={serialOutputRef}
                serialOutputRef2={serialOutputRef2}
                isRunning={isRunning}
                boardInputs={boardInputs}
                setBoardInputs={setBoardInputs}
                sendSerialInput={sendSerialInput}
                hardwareConnected={hardwareConnected}
                boardLineEndings={boardLineEndings}
                setBoardLineEndings={setBoardLineEndings}
                serialLineEnding={serialLineEnding}
                theme={theme}
                showAddChannel={showAddChannel}
                setShowAddChannel={setShowAddChannel}
                plotterPaused={plotterPaused}
                setPlotterPaused={setPlotterPaused}
                plotDataRef={plotDataRef}
                plotBoundsRef={plotBoundsRef}
                selectedPlotPins={selectedPlotPins}
                setSelectedPlotPins={setSelectedPlotPins}
                plotterTimeDiv={plotterTimeDiv}
                setPlotterTimeDiv={setPlotterTimeDiv}
                isPlotterVisible={isPlotterVisible}
                serialPlotLabelsRef={serialPlotLabelsRef}
                onPointerDownSerialResize={onPointerDownSerialResize}
                onPointerMoveSerialResize={onPointerMoveSerialResize}
                onPointerUpSerialResize={onPointerUpSerialResize}
                isSerialResizing={isSerialResizing}
                isCompactPanel={isCompactPanel}
              />
            )}
{codeTab === 'block' && editingDisabled && (
              <div style={{ position: 'absolute', top: 12, right: 12, zIndex: 5, background: 'rgba(15,23,42,0.92)', color: '#fff', border: '1px solid rgba(148,163,184,0.35)', borderRadius: 10, padding: '8px 10px', fontSize: 11, maxWidth: 220 }}>
                {editingDisabledMessage}
              </div>
            )}
            {/* Block editor — always mounted to preserve workspace state, hidden via CSS when not active */}
            <div data-tour-step="blockly" style={{ display: codeTab === 'block' ? 'flex' : 'none', flex: 1, flexDirection: 'column', overflow: 'hidden', position: 'relative', pointerEvents: editingDisabled ? 'none' : 'auto' }}>
              {demoEditorMode === 'code' && (
                <div style={{
                  padding: '8px 14px',
                  background: theme === 'light' ? 'rgba(234, 179, 8, 0.08)' : 'rgba(234, 179, 8, 0.14)',
                  borderBottom: '1px solid rgba(234, 179, 8, 0.25)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  color: 'var(--text)',
                  fontSize: 12,
                  fontWeight: 600,
                  gap: 10,
                  flexShrink: 0,
                  zIndex: 10
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 14 }}>💻</span>
                    <span><strong>Code Mode:</strong> Editing is active in Code tab. Blocks are locked in view-only mode.</span>
                  </div>
                  <span style={{ fontSize: 10, color: '#fbbf24', background: 'rgba(234,179,8,0.2)', border: '1px solid rgba(234,179,8,0.35)', padding: '2px 8px', borderRadius: 4, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    View-Only
                  </span>
                </div>
              )}
              {blocklyDisabled ? (
                /* ── Block editor disabled placeholder ─────────────── */
                <div style={{
                  flex: 1, display: 'flex', flexDirection: 'column',
                  alignItems: 'center', justifyContent: 'center',
                  gap: 12, padding: 24, textAlign: 'center',
                  background: 'var(--bg)',
                }}>
                  <span style={{ fontSize: 36, opacity: 0.4 }}>🧱</span>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text2)' }}>Block Editor is disabled</div>
                  <div style={{ fontSize: 11, color: 'var(--text3)', maxWidth: 220, lineHeight: 1.5 }}>
                    Block coding is turned off to improve canvas performance.
                  </div>
                  <button
                    onClick={toggleBlocklyDisabled}
                    style={{
                      marginTop: 4,
                      padding: '7px 18px',
                      background: 'var(--accent)',
                      color: '#fff',
                      border: 'none',
                      borderRadius: 8,
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    Enable Block Editor
                  </button>
                </div>
              ) : (
                /* ── Block editor enabled — kept mounted to preserve state ── */
                <React.Suspense fallback={<div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text3)', fontSize: 13, fontFamily: 'JetBrains Mono, monospace' }}>Loading Block Editor...</div>}>
                  <BlocklyEditor
                    onExportCode={(generated) => { if (!editingDisabled && demoEditorMode !== 'code') { if (setCode) setCode(generated); setCodeTab('code'); } }}
                    onChange={(generated) => {
                      if (!editingDisabled && demoEditorMode !== 'code') {
                        setBlocklyGeneratedCode(generated);
                        const store = useEditorStore.getState();
                        const inoFiles = (store.projectFiles || []).filter(
                          (f) => f && f.kind === 'code' && String(f.name || '').toLowerCase().endsWith('.ino')
                        );
                        inoFiles.forEach((f) => store.setFileContent(f.id, generated));
                        const isNonInoActive = activeFile && !String(activeFile.name || '').toLowerCase().endsWith('.ino');
                        if (!isNonInoActive && setCode) {
                          setCode(generated);
                        }
                        setInoManualEditEnabled(false);
                      }
                    }}
                    onPythonChange={(pyCode) => {
                      if (!editingDisabled && demoEditorMode !== 'code' && typeof pyCode === 'string') {
                        blocklyPythonRef.current = pyCode;
                        const store = useEditorStore.getState();
                        const boards = Array.from((boardComponentMap || new Map()).values());
                        boards.forEach((comp) => {
                          const kind = serialBoardKinds?.[comp.id] || '';
                          const isPythonCapable = /(esp32|rp2040|pico)/i.test(kind) || /(esp32|rp2040|pico)/i.test(comp?.type || '');
                          if (!isPythonCapable) return;
                          const pyPath = `project/${comp.id}/main.py`;
                          const existing = (store.projectFiles || []).find((f) => f.id === pyPath || f.path === pyPath);
                          if (existing) {
                            store.setFileContent(existing.id, pyCode);
                          } else if (pyCode.trim()) {
                            store.setProjectFiles((prev) => [
                              ...(prev || []),
                              {
                                id: pyPath,
                                path: pyPath,
                                name: 'main.py',
                                kind: 'code',
                                boardId: comp.id,
                                boardKind: kind,
                                content: pyCode,
                                dirty: true,
                              },
                            ]);
                          }
                        });
                        const isPyActive = activeFile && String(activeFile.name || '').toLowerCase().endsWith('.py');
                        if (isPyActive && setCode) {
                          setCode(pyCode);
                        }
                      }
                    }}
                    xml={blocklyXml}
                    onXmlChange={(nextXml) => { if (!editingDisabled && demoEditorMode !== 'code') setBlocklyXml(nextXml); }}
                    useBlocklyCode={useBlocklyCode}
                    onToggleUseBlocklyCode={() => { if (!editingDisabled && demoEditorMode !== 'code') setUseBlocklyCode(!useBlocklyCode); }}
                    visible={codeTab === 'block'}
                    boardKind={(serialBoardFilter && serialBoardFilter !== 'all') ? (serialBoardKinds?.[serialBoardFilter] || 'arduino_uno') : (Object.values(serialBoardKinds || {})[0] || 'arduino_uno')}
                    boardTypes={boardTypes}
                    isMobile={false}
                    isManualChangeDetected={isManualChangeDetected}
                    readOnly={demoEditorMode === 'code'}
                  />
                </React.Suspense>
              )}
            </div>
            
          </div>
        </div>
      )}
    </aside>
  );
});
const RightPanelBase = React.forwardRef((props, ref) => {
  const {
    isPanelOpen, panelWidth, isDragging, onMouseDownResize, setIsPanelOpen,
    explorerWidth, isExplorerDragging, onMouseDownExplorerResize,
    selected, setSelected, theme, projectName,
    validationErrors, showValidation, setShowValidation,
    healthScore, applyFix,
    codeTab, setCodeTab, code, setCode,
    blocklyXml, setBlocklyXml,
    blocklyGeneratedCode, setBlocklyGeneratedCode,
    useBlocklyCode, setUseBlocklyCode,
    blocklyDisabled, setBlocklyDisabled,
    projectFiles, openCodeTabs, activeCodeFileId, showCodeExplorer, onToggleCodeExplorer, onOpenCodeFile, onCloseCodeTab,
    onSaveCodeFile, onUpdateCodeFileContent, onDuplicateCodeFile, onRenameCodeFile, onDeleteCodeFile, onDownloadCodeFile,
    onToggleCodeFileDisabled,
    onCreateCodeFile, onCreateCodeTab, onUploadCodeFile,
    libQuery, setLibQuery, handleSearchLibraries, isSearchingLib, libMessage, libInstalled, libResults, handleInstallLibrary, installingLib,
    serialPaused, setSerialPaused, isRunning, serialHistory, setSerialHistory, serialOutputRef, serialInput, setSerialInput, sendSerialInput, clearSerialMonitor,
    serialViewMode, setSerialViewMode, serialBoardFilter, setSerialBoardFilter, serialBoardOptions, serialBoardLabels, serialBoardKinds, serialBoardSourceModes, serialBaudRate, setSerialBaudRate, serialBaudOptions, serialLineEnding, setSerialLineEnding,
    hardwareConnected,
    plotterPaused, setPlotterPaused, plotDataRef, plotBoundsRef, selectedPlotPins, setSelectedPlotPins, serialPlotLabelsRef,
    isPlotterVisible,
    showConnectionsPanel, wires, updateWireColor, deleteWire,
    components = [],
    boardComponentMap, updateComponentAttr, onToggleBoardFirmwareSource,
    onApplyCreatorComponent, onPlaceCreatorComponent, onExportCreatorComponent, onDeleteCreatorComponent, appendConsoleEntry,
    demoEditorMode,
    editingDisabled,
    editingDisabledMessage,
    boardLineEndings, setBoardLineEndings,
    boardAutoscrolls, setBoardAutoscrolls,
    boardBaudRates, setBoardBaudRates,
    boardPausedStates, setBoardPausedStates,
    boardInputs, setBoardInputs,
    isSerialSplit, setIsSerialSplit,
    serialSplitRatio, setSerialSplitRatio,
    serialBoardFilter2, setSerialBoardFilter2,
    plotterTimeDiv, setPlotterTimeDiv,
    debugControls = null,
    showDebugPanel = true,
    isCompactPanel = false,
  } = props;

  const [activePanel, setActivePanel] = React.useState('code');

  React.useEffect(() => {
    if (codeTab === 'serial') setActivePanel('serial');
    else if (codeTab === 'debug') setActivePanel('debug');
    else setActivePanel('code');
  }, [codeTab]);

  return (
    <RightPanelInternal
      ref={ref}
      {...{
        isPanelOpen, panelWidth, isDragging, onMouseDownResize, setIsPanelOpen,
        explorerWidth, isExplorerDragging, onMouseDownExplorerResize,
        selected, setSelected, theme, projectName,
        validationErrors, showValidation, setShowValidation,
        healthScore, applyFix,
        demoEditorMode,
        codeTab, setCodeTab, code, setCode,
        blocklyXml, setBlocklyXml,
        blocklyGeneratedCode, setBlocklyGeneratedCode,
        useBlocklyCode, setUseBlocklyCode,
        blocklyDisabled, setBlocklyDisabled,
        projectFiles, openCodeTabs, activeCodeFileId, showCodeExplorer, onToggleCodeExplorer, onOpenCodeFile, onCloseCodeTab,
        onSaveCodeFile, onUpdateCodeFileContent, onDuplicateCodeFile, onRenameCodeFile, onDeleteCodeFile, onDownloadCodeFile,
        onToggleCodeFileDisabled,
        onCreateCodeFile, onCreateCodeTab, onUploadCodeFile,
        libQuery, setLibQuery, handleSearchLibraries, isSearchingLib, libMessage, libInstalled, libResults, handleInstallLibrary, installingLib,
        serialPaused, setSerialPaused, isRunning, serialHistory, setSerialHistory, serialOutputRef, serialInput, setSerialInput, sendSerialInput, clearSerialMonitor,
        serialViewMode, setSerialViewMode, serialBoardFilter, setSerialBoardFilter, serialBoardOptions, serialBoardLabels, serialBoardKinds, serialBoardSourceModes, serialBaudRate, setSerialBaudRate, serialBaudOptions, serialLineEnding, setSerialLineEnding,
    hardwareConnected,
    plotterPaused, setPlotterPaused, plotDataRef, plotBoundsRef, selectedPlotPins, setSelectedPlotPins, serialPlotLabelsRef,
    isPlotterVisible,
    showConnectionsPanel, wires, updateWireColor, deleteWire,
        components,
        boardComponentMap, updateComponentAttr, onToggleBoardFirmwareSource,
        onApplyCreatorComponent, onPlaceCreatorComponent, onExportCreatorComponent, onDeleteCreatorComponent, appendConsoleEntry,
        editingDisabled,
        editingDisabledMessage,
        boardLineEndings, setBoardLineEndings,
        boardAutoscrolls, setBoardAutoscrolls,
        boardBaudRates, setBoardBaudRates,
        boardPausedStates, setBoardPausedStates,
        boardInputs, setBoardInputs,
        isSerialSplit, setIsSerialSplit,
        serialSplitRatio, setSerialSplitRatio,
        serialBoardFilter2, setSerialBoardFilter2,
        plotterTimeDiv, setPlotterTimeDiv,
        debugControls,
        showDebugPanel,
        isCompactPanel
      }}
    />
  );
});




// Perf: serial flushes create a new serialHistory array identity 10x/s. The default
// shallow memo would re-render on every flush (serialHistory always !==). Instead,
// re-render only when the VISIBLE serial content actually changes:
// - history length, last entry id, or board filter/deps change.
// All other props use Object.is semantics. Ref objects (plotDataRef etc.) are stable.
const serialVisibleKey = (p) => {
  const h = p.serialHistory;
  const last = h && h.length > 0 ? h[h.length - 1] : null;
  const pins = p.selectedPlotPins;
  return [h ? h.length : 0, last && last.id !== undefined ? last.id : null, p.serialBoardFilter, p.serialBoardFilter2, p.serialViewMode, p.codeTab, p.isSerialSplit, pins ? pins.length : 0, p.plotterPaused, p.plotterTimeDiv].join('|');
};
export const RightPanel = React.memo(RightPanelBase, (prev, next) => {
  const pk = serialVisibleKey(prev);
  const nk = serialVisibleKey(next);
  if (pk !== nk) return false;
  // Debug tab state changes at most on user action / worker reply — compare
  // by identity except the debugControls bundle, which mutates every render
  // (hook returns fresh callbacks). Compare its visible leaves instead.
  const debugKey = (p) => {
    const d = p.debugControls;
    if (!d) return "none";
    return [
      d.halted, d.isRecording,
      d.watchPins?.length ?? 0,
      d.watchPins?.map((w) => `${w.pin}=${w.expectHigh ? 1 : 0}`).join(",") ?? "",
      (d.pcBreakpoints || []).join(","),
      d.recordLog?.length ?? 0,
      d.replayDigest ?? "",
      d.memView ? `${d.memView.addr}:${(d.memView.mem || []).join(",")}` : "",
      JSON.stringify(d.snapshot ?? null),
      d.stepCycles ?? 0,
    ].join("|");
  };
  if (debugKey(prev) !== debugKey(next)) return false;
  const keys = Object.keys(next);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === 'serialHistory' || k === 'debugControls') continue;
    if (!Object.is(prev[k], next[k])) return false;
  }
  return true;
});
