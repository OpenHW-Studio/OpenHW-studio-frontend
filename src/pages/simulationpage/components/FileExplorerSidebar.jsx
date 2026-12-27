import React from 'react';
import { UF2_PAYLOAD_PREFIX } from '../constants/simulatorConstants';

const DISABLED_FILE_SUFFIX = '.disabled';

// Binary project files (.uf2 firmware payloads, stored as UF2BASE64:…)
// are shown in the tree but never opened in the text editor.
export const isBinaryProjectFile = (file) => {
  const name = String(file?.name || file?.path || '').toLowerCase();
  const dot = name.lastIndexOf('.');
  if (dot >= 0 && name.slice(dot) === '.uf2') return true;
  return String(file?.content || '').startsWith(UF2_PAYLOAD_PREFIX);
};

const formatFileSize = (file) => {
  const raw = String(file?.content || '');
  let bytes = raw.length;
  if (raw.startsWith(UF2_PAYLOAD_PREFIX)) {
    bytes = Math.max(0, Math.floor(((raw.length - UF2_PAYLOAD_PREFIX.length) * 3) / 4));
  }
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
};

const EXT_BADGES = {
  '.py': ['Py', '#3776ab'], '.ino': ['C++', '#5b8def'], '.c': ['C', '#5b8def'],
  '.cpp': ['C++', '#5b8def'], '.h': ['H', '#7aa2f7'], '.hpp': ['H', '#7aa2f7'],
  '.txt': ['TXT', '#94a3b8'], '.json': ['JSN', '#c9a227'], '.uf2': ['UF2', '#e06c75'],
  '.xml': ['XML', '#94a3b8'], '.asm': ['ASM', '#a371f7'], '.s': ['ASM', '#a371f7'],
};

const extBadge = (file) => {
  const name = String(file?.name || '');
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
  return EXT_BADGES[ext] || [(ext.slice(1, 4) || 'FILE').toUpperCase(), '#94a3b8'];
};

const isHiddenPath = (file) =>
  String(file?.path || file?.name || '').split('/').some((seg) => seg.startsWith('.') && seg.length > 1);

// Build a directory tree from a flat file list relative to `prefix`.
const buildFileTree = (files, prefix) => {
  const root = { dirs: {}, files: [] };
  for (const file of files) {
    const p = String(file?.path || file?.name || '');
    const rel = p.startsWith(prefix) ? p.slice(prefix.length) : (file?.name || p);
    const segs = rel.split('/').filter(Boolean);
    let node = root;
    for (let i = 0; i < segs.length - 1; i += 1) {
      if (!node.dirs[segs[i]]) node.dirs[segs[i]] = { dirs: {}, files: [] };
      node = node.dirs[segs[i]];
    }
    node.files.push(file);
  }
  return root;
};

const FileItem = React.memo(({
  file,
  activeCodeFileId,
  theme,
  onOpenCodeFile,
  onDownloadCodeFile,
  setCodeTab,
  setFileMenu,
  setSelected,
  isNested = false,
  depth = null
}) => {
  const isActive = activeCodeFileId === file.id;
  const isDisabled = String(file.name || '').toLowerCase().endsWith(DISABLED_FILE_SUFFIX);
  const isBinary = isBinaryProjectFile(file);
  const [badge, badgeColor] = extBadge(file);
  const itemDepth = depth == null ? (isNested ? 1 : 0) : depth;

  const handleClick = React.useCallback((e) => {
    e.stopPropagation();
    if (setFileMenu) setFileMenu(null);
    if (isBinary) {
      // Binary files are listed (and downloadable) but never opened
      // in the text editor.
      if (setSelected) setSelected(file.id);
      return;
    }
    if (setCodeTab) setCodeTab('code');
    if (onOpenCodeFile) onOpenCodeFile(file.id);
    if (setSelected) setSelected(null);
  }, [file.id, isBinary, onOpenCodeFile, setCodeTab, setFileMenu, setSelected]);

  const handleDownload = React.useCallback((e) => {
    e.stopPropagation();
    if (onDownloadCodeFile) onDownloadCodeFile(file.id);
  }, [file.id, onDownloadCodeFile]);

  const handleContextMenu = React.useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    if (setFileMenu) setFileMenu({ x: e.clientX, y: e.clientY, fileId: file.id });
  }, [file.id, setFileMenu]);

  const textColor = isActive 
    ? (theme === 'light' ? '#0284c7' : '#00d4ff') 
    : (theme === 'light' ? (isNested ? '#475569' : '#334155') : '#e2e8f0');

  const bgColor = isActive 
    ? (theme === 'light' ? 'rgba(2,132,199,0.1)' : 'rgba(0,212,255,0.1)') 
    : 'transparent';

  const borderLeftColor = isActive 
    ? (theme === 'light' ? '#0284c7' : '#00d4ff') 
    : 'transparent';

  return (
    <div
      key={file.id}
      data-tour-file={file.name}
      data-file-id={file.id}
      data-binary={isBinary ? 'true' : undefined}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      title={isBinary ? 'Binary file — shown here, downloadable, not opened in the editor' : file.name}
      style={{
        padding: `4px 12px 4px ${16 + itemDepth * 16}px`,
        fontSize: 13,
        cursor: 'pointer',
        color: textColor,
        background: bgColor,
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        borderLeft: `2px solid ${borderLeftColor}`,
        fontFamily: "'Inter', sans-serif",
        transition: 'all 0.1s',
        textDecoration: isDisabled ? 'line-through' : 'none',
        opacity: isDisabled ? 0.6 : 1,
      }}
      className="hover:bg-[rgba(255,255,255,0.03)]"
    >
      <span
        aria-hidden="true"
        style={{
          flexShrink: 0, minWidth: 26, textAlign: 'center', padding: '0 3px',
          fontSize: 9, fontWeight: 800, fontFamily: "'JetBrains Mono', monospace",
          color: badgeColor, border: `1px solid ${badgeColor}`, borderRadius: 3, opacity: 0.9,
        }}
      >
        {badge}
      </span>
      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {String(file.name || '').split('/').pop()}{file.dirty ? ' *' : ''}
      </span>
      <span style={{ flexShrink: 0, fontSize: 10, opacity: 0.55, fontFamily: "'JetBrains Mono', monospace" }}>
        {formatFileSize(file)}
      </span>
      {onDownloadCodeFile && (
        <button
          onClick={handleDownload}
          title={isBinary ? 'Download binary file' : 'Download file'}
          aria-label={`Download ${file.name}`}
          style={{ flexShrink: 0, background: 'transparent', border: 'none', cursor: 'pointer', color: 'inherit', padding: 1, display: 'flex', opacity: 0.65 }}
          className="hover:opacity-100"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
        </button>
      )}
    </div>
  );
});

// One collapsible subdirectory level inside a board/component folder.
const DirNode = React.memo(({
  name,
  node,
  depth,
  dirPath,
  collapsedBoards,
  setCollapsedBoards,
  fileSharedProps,
}) => {
  const folderKey = `dir:${dirPath}`;
  const isCollapsed = Boolean(collapsedBoards?.[folderKey]);
  const handleToggle = React.useCallback((e) => {
    e.stopPropagation();
    if (setCollapsedBoards) {
      setCollapsedBoards((prev) => ({ ...prev, [folderKey]: !prev[folderKey] }));
    }
  }, [folderKey, setCollapsedBoards]);
  const color = fileSharedProps.theme === 'light' ? '#475569' : '#94a3b8';
  const dirNames = Object.keys(node.dirs).sort((a, b) => a.localeCompare(b));
  return (
    <div>
      <button
        onClick={handleToggle}
        data-dir={dirPath}
        title={isCollapsed ? 'Expand folder' : 'Collapse folder'}
        style={{
          width: '100%', textAlign: 'left', padding: `3px 12px 3px ${16 + depth * 16}px`,
          fontSize: 12, color, background: 'transparent', border: 'none', cursor: 'pointer',
          display: 'flex', alignItems: 'center', gap: 6, fontFamily: "'Inter', sans-serif",
        }}
        className="hover:bg-[rgba(255,255,255,0.02)]"
      >
        <span style={{ width: 14, display: 'inline-flex', justifyContent: 'center', opacity: 0.8 }}>
          {!isCollapsed ? (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
          ) : (
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
          )}
        </span>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}/</span>
      </button>
      {!isCollapsed && (
        <>
          {dirNames.map((dn) => (
            <DirNode
              key={`${dirPath}/${dn}`}
              name={dn}
              node={node.dirs[dn]}
              depth={depth + 1}
              dirPath={`${dirPath}/${dn}`}
              collapsedBoards={collapsedBoards}
              setCollapsedBoards={setCollapsedBoards}
              fileSharedProps={fileSharedProps}
            />
          ))}
          {node.files.map((file) => (
            <FileItem key={file.id} file={file} depth={depth + 1} isNested {...fileSharedProps} />
          ))}
        </>
      )}
    </div>
  );
});

const BoardFolder = React.memo(({
  group,
  collapsedBoards,
  setCollapsedBoards,
  selected,
  setSelected,
  boardColors,
  theme,
  activeCodeFileId,
  onOpenCodeFile,
  onDownloadCodeFile,
  setCodeTab,
  setFileMenu,
  setFolderMenu,
  showHidden = false,
  folderKind = 'board'
}) => {
  const fileSharedProps = {
    activeCodeFileId,
    theme,
    onOpenCodeFile,
    onDownloadCodeFile,
    setCodeTab,
    setFileMenu,
    setSelected,
  };
  // Nested directory tree relative to this folder's root segment.
  const treePrefix = folderKind === 'component'
    ? `project/components/${group.boardId}/`
    : `project/${group.boardId}/`;
  const visibleFiles = (group.files || []).filter((f) => showHidden || !isHiddenPath(f));
  const tree = buildFileTree(visibleFiles, treePrefix);
  const isComponentFolder = folderKind === 'component';
  const folderKey = isComponentFolder ? `component:${group.boardId}` : group.boardId;
  const isCollapsed = Boolean(collapsedBoards[folderKey]);
  const isSelected = selected === folderKey;

  const handleClick = React.useCallback((e) => {
    e.stopPropagation();
    if (setCollapsedBoards) {
      setCollapsedBoards((prev) => ({ ...prev, [folderKey]: !prev[folderKey] }));
    }
    if (setSelected) setSelected(folderKey);
    if (setFileMenu) setFileMenu(null);
    if (setFolderMenu) setFolderMenu(null);
  }, [folderKey, setCollapsedBoards, setFileMenu, setFolderMenu, setSelected]);

  const handleContextMenu = React.useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    if (setFolderMenu) {
      setFolderMenu(isComponentFolder
        ? { x: e.clientX, y: e.clientY, boardId: group.boardId, kind: 'component', componentFolder: group.boardId }
        : { x: e.clientX, y: e.clientY, boardId: group.boardId });
    }
    if (setFileMenu) setFileMenu(null);
  }, [group.boardId, isComponentFolder, setFileMenu, setFolderMenu]);

  const folderColor = boardColors[group.boardId] || (theme === 'light' ? '#475569' : '#94a3b8');

  return (
    <div>
      <button
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        style={{
          width: '100%',
          textAlign: 'left',
          padding: '6px 12px',
          fontSize: 12,
          color: folderColor,
          fontWeight: 800,
          fontFamily: "'Inter', sans-serif",
          background: isSelected ? (theme === 'light' ? 'rgba(2,132,199,0.05)' : 'rgba(0,212,255,0.05)') : 'transparent',
          border: 'none',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          transition: 'all 0.1s',
          textTransform: 'uppercase',
          letterSpacing: 0.8
        }}
        title={isCollapsed ? 'Expand folder' : 'Collapse folder'}
        className="hover:bg-[rgba(255,255,255,0.02)]"
      >
        <span style={{ width: 16, display: 'inline-flex', justifyContent: 'center', opacity: 0.8 }}>
          {!isCollapsed ? (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
          )}
        </span>
        <span style={{ opacity: 0.70 }}>{group.boardId}</span>
      </button>

      {!isCollapsed && (
        <>
          {Object.keys(tree.dirs).sort((a, b) => a.localeCompare(b)).map((dn) => (
            <DirNode
              key={`${folderKey}/${dn}`}
              name={dn}
              node={tree.dirs[dn]}
              depth={1}
              dirPath={`${folderKey}/${dn}`}
              collapsedBoards={collapsedBoards}
              setCollapsedBoards={setCollapsedBoards}
              fileSharedProps={fileSharedProps}
            />
          ))}
          {tree.files.map((file) => (
            <FileItem key={file.id} file={file} depth={1} isNested {...fileSharedProps} />
          ))}
        </>
      )}
    </div>
  );
});

export const FileExplorerSidebar = React.memo(({
  explorerRef,
  isExplorerDragging,
  explorerWidth,
  theme,
  projectName,
  projectRootFiles,
  projectBoardFiles,
  projectComponentFiles = [],
  activeCodeFileId,
  selected,
  setSelected,
  onOpenCodeFile,
  onDownloadCodeFile,
  onUploadCodeFile,
  setCodeTab,
  onCreateCodeFile,
  onSaveCodeFile,
  setFileMenu,
  setFolderMenu,
  collapsedBoards,
  setCollapsedBoards,
  boardColors = {},
  isActiveFileLibraryTxt,
  isActiveFileIno,
  hasBlocksInCanvas,
  isLibPanelOpen,
  setIsLibPanelOpen,
  inoManualEditEnabled,
  setInoManualEditEnabled,
  onMouseDownExplorerResize,
}) => {
  const [showHidden, setShowHidden] = React.useState(false);

  const handleToggleHidden = React.useCallback((e) => {
    e.stopPropagation();
    setShowHidden((prev) => !prev);
  }, []);

  const handleUploadFile = React.useCallback((e) => {
    e.stopPropagation();
    if (setFileMenu) setFileMenu(null);
    if (onUploadCodeFile) onUploadCodeFile();
  }, [onUploadCodeFile, setFileMenu]);

  const handleEmptyClick = React.useCallback((e) => {
    if (e.target !== e.currentTarget) return;
    if (setSelected) setSelected(null);
    if (onOpenCodeFile) onOpenCodeFile(null);
    if (setFileMenu) setFileMenu(null);
  }, [onOpenCodeFile, setFileMenu, setSelected]);

  const handleNewFile = React.useCallback((e) => {
    e.stopPropagation();
    if (onCreateCodeFile) onCreateCodeFile('Untitled', true);
  }, [onCreateCodeFile]);

  const handleSaveFile = React.useCallback((e) => {
    e.stopPropagation();
    if (onSaveCodeFile && activeCodeFileId) onSaveCodeFile(activeCodeFileId);
  }, [activeCodeFileId, onSaveCodeFile]);

  const handleToggleLib = React.useCallback((e) => {
    e.stopPropagation();
    if (setFileMenu) setFileMenu(null);
    if (setIsLibPanelOpen) setIsLibPanelOpen(!isLibPanelOpen);
  }, [isLibPanelOpen, setFileMenu, setIsLibPanelOpen]);

  const handleToggleInoEdit = React.useCallback((e) => {
    e.stopPropagation();
    if (setFileMenu) setFileMenu(null);
    if (!inoManualEditEnabled) {
      const confirmEnable = window.confirm(
        "⚠️ Warning: Enabling manual text editing allows you to type directly in the code editor. However, any future block changes will replace your manual edits! Do you want to enable manual editing?"
      );
      if (confirmEnable && setInoManualEditEnabled) {
        setInoManualEditEnabled(true);
      }
    } else {
      if (setInoManualEditEnabled) setInoManualEditEnabled(false);
    }
  }, [inoManualEditEnabled, setFileMenu, setInoManualEditEnabled]);

  return (
    <>
      <div
        ref={explorerRef}
        className="code-explorer-container"
        style={{
          width: isExplorerDragging ? 'var(--explorer-width)' : explorerWidth,
          maxWidth: 200,
          borderRight: theme === 'light' ? '1px solid #cbd5e1' : '1px solid #1e2d47',
          display: 'flex',
          flexDirection: 'column',
          background: theme === 'light' ? '#f1f5f9' : '#090e1a',
          flexShrink: 0,
          willChange: isExplorerDragging ? 'width' : 'auto',
          contain: isExplorerDragging ? 'size layout paint' : 'none',
        }}
      >
        {/* Header */}
        <div style={{
          padding: '10px 12px',
          fontSize: 11,
          color: theme === 'light' ? '#475569' : '#94a3b8',
          textTransform: 'uppercase',
          letterSpacing: 1.2,
          fontWeight: 800,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderBottom: theme === 'light' ? '1px solid #cbd5e1' : '1px solid #1e2d47',
          background: theme === 'light' ? '#e2e8f0' : '#0d1525'
        }}>
          <span>Explorer</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              onClick={handleToggleHidden}
              title={showHidden ? 'Hide dotfiles' : 'Show hidden (dot) files'}
              aria-pressed={showHidden}
              style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'inherit', padding: 2, display: 'flex', opacity: showHidden ? 1 : 0.7 }}
              className="hover:opacity-100"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>
            </button>
            {onUploadCodeFile && (
              <button
                onClick={handleUploadFile}
                title="Upload File"
                style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'inherit', padding: 2, display: 'flex', opacity: 0.7 }}
                className="hover:opacity-100"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" y1="3" x2="12" y2="15" /></svg>
              </button>
            )}
            <button
              onClick={handleNewFile}
              title="New File"
              style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'inherit', padding: 2, display: 'flex', opacity: 0.7 }}
              className="hover:opacity-100"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
            </button>
            <button
              onClick={handleSaveFile}
              title="Save"
              style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'inherit', padding: 2, display: 'flex', opacity: 0.7 }}
              className="hover:opacity-100"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>
            </button>
          </div>
        </div>

        {/* Scrollable File Tree */}
        <div className="panel-scroll" onClick={handleEmptyClick} style={{ flex: 1, overflow: 'auto', cursor: 'default', padding: '4px 0' }}>
          <div style={{ padding: '8px 12px', fontSize: 11, color: theme === 'light' ? '#0284c7' : '#00d4ff', fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5, opacity: 0.8 }}>{projectName || 'project'}</div>

          {(projectRootFiles || []).filter((f) => showHidden || !isHiddenPath(f)).map((file) => (
            <FileItem
              key={file.id}
              file={file}
              activeCodeFileId={activeCodeFileId}
              theme={theme}
              onOpenCodeFile={onOpenCodeFile}
              onDownloadCodeFile={onDownloadCodeFile}
              setCodeTab={setCodeTab}
              setFileMenu={setFileMenu}
              setSelected={setSelected}
              isNested={false}
            />
          ))}

          {projectBoardFiles.map((group) => (
            <BoardFolder
              key={group.boardId}
              group={group}
              collapsedBoards={collapsedBoards}
              setCollapsedBoards={setCollapsedBoards}
              selected={selected}
              setSelected={setSelected}
              boardColors={boardColors}
              theme={theme}
              activeCodeFileId={activeCodeFileId}
              onOpenCodeFile={onOpenCodeFile}
              onDownloadCodeFile={onDownloadCodeFile}
              showHidden={showHidden}
              setCodeTab={setCodeTab}
              setFileMenu={setFileMenu}
              setFolderMenu={setFolderMenu}
            />
          ))}

          {projectComponentFiles.length > 0 && (
            <div style={{ marginTop: 6 }}>
              <div style={{ padding: '6px 12px 2px', fontSize: 10, fontWeight: 800, textTransform: 'uppercase', letterSpacing: 1, color: theme === 'light' ? '#0284c7' : '#00d4ff', opacity: 0.85 }}>
                Components
              </div>
              {projectComponentFiles.map((group) => (
                <BoardFolder
                  key={`component-${group.boardId}`}
                  group={group}
                  folderKind="component"
                  collapsedBoards={collapsedBoards}
                  setCollapsedBoards={setCollapsedBoards}
                  selected={selected}
                  setSelected={setSelected}
                  boardColors={boardColors}
                  theme={theme}
                  activeCodeFileId={activeCodeFileId}
                  onOpenCodeFile={onOpenCodeFile}
                  onDownloadCodeFile={onDownloadCodeFile}
                  showHidden={showHidden}
                  setCodeTab={setCodeTab}
                  setFileMenu={setFileMenu}
                  setFolderMenu={setFolderMenu}
                />
              ))}
            </div>
          )}
        </div>

        {/* Libraries Button at bottom of Explorer */}
        {isActiveFileLibraryTxt && (
          <div style={{ padding: '8px 10px', borderTop: '1px solid var(--border)', background: 'rgba(0,0,0,0.05)' }}>
            <button
              data-tour-step="library"
              onClick={handleToggleLib}
              className="group"
              style={{
                width: '100%',
                padding: '8px 12px',
                borderRadius: '8px',
                background: isLibPanelOpen ? 'rgba(0,255,255,0.1)' : 'transparent',
                border: `1px solid ${isLibPanelOpen ? 'var(--accent)' : 'var(--border)'}`,
                color: isLibPanelOpen ? 'var(--accent)' : 'var(--text2)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: isLibPanelOpen ? 1 : 0.7 }}>
                <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
                <path d="M12 6v10" />
                <path d="M8 10h8" />
              </svg>
              <span>Libraries</span>
            </button>
          </div>
        )}

        {/* 
          Edit Enable / Disable Button at bottom of Explorer for .ino files 
          NOTE: This button has been hidden per user request. 
        */}
        {/* {isActiveFileIno && hasBlocksInCanvas && (
          <div style={{ padding: '8px 10px', borderTop: '1px solid var(--border)', background: 'rgba(0,0,0,0.05)' }}>
            ... button code hidden ...
          </div>
        )} */}
      </div>
      {/* Internal Explorer Resize Handle */}
      <div
        onMouseDown={onMouseDownExplorerResize}
        style={{
          width: 4,
          cursor: 'col-resize',
          background: isExplorerDragging ? 'var(--accent)' : 'transparent',
          zIndex: 10,
          transition: 'background 0.2s',
          borderRight: '1px solid var(--border)',
          marginLeft: -2,
          marginRight: -2,
        }}
        className="hover:bg-[var(--accent)]"
      />
    </>
  );
});
