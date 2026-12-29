import React, { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  ShieldCheck,
  Users,
  BookOpen,
  GraduationCap,
  Search,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  ChevronRight,
  ChevronDown,
  X,
  Wifi,
  WifiOff,
  Lock,
  Unlock,
  KeyRound,
  RefreshCw,
  UserPlus,
  Archive,
} from 'lucide-react';
import './OrgGraphExplorer.css';

const NODE_TYPE_META = {
  institute: { label: 'Institute', icon: Building2, accent: '#3b82f6', column: 0 },
  manager:   { label: 'Manager',   icon: ShieldCheck, accent: '#8b5cf6', column: 1 },
  teacher:   { label: 'Teacher',   icon: Users, accent: '#06b6d4', column: 1 },
  classroom: { label: 'Classroom', icon: BookOpen, accent: '#f59e0b', column: 2 },
  student:   { label: 'Student',   icon: GraduationCap, accent: '#10b981', column: 3 },
};

const NODE_WIDTH = 236;
const NODE_HEIGHT = 82;
const COL_GAP = 84;
const ROW_GAP = 22;
const PADDING = 28;

const normalizeNodeType = (rawType) => {
  const t = String(rawType || '').toLowerCase();
  if (t === 'institute_admin' || t === 'manager') return 'manager';
  if (t === 'institute' || t === 'teacher' || t === 'classroom' || t === 'student') return t;
  return 'student';
};

const getNodeStatus = (node) => {
  if (node.type === 'institute') {
    if (node.status === 'suspended') return 'suspended';
    return node.campusOnline || node.meta?.campusOnline || node.data?.campusOnline ? 'online' : 'offline';
  }
  if (node.archived || node.meta?.archived || node.data?.archived || node.status === 'archived') return 'archived';
  if (node.isBlocked || node.meta?.isBlocked || node.data?.isBlocked) return 'blocked';
  return String(node.status || node.meta?.status || node.data?.status || 'active').toLowerCase();
};

const statusPillModifier = (status) => {
  if (status === 'active' || status === 'online' || status === 'approved') return 'og-status-pill--ok';
  if (status === 'pending') return 'og-status-pill--pending';
  if (status === 'suspended' || status === 'blocked' || status === 'archived') return 'og-status-pill--bad';
  return 'og-status-pill--neutral';
};

const normalizeNode = (raw) => {
  const type = normalizeNodeType(raw.type || raw.nodeType || raw.role);
  const meta = { ...(raw.meta || {}), ...(raw.data || {}) };
  const id = String(raw.id || raw._id);
  return {
    ...raw,
    id,
    entityId: String(raw.entityId || raw.rawId || raw._id || id.replace(/^[a-z]+:/, '')),
    type,
    label: raw.label || raw.name || meta.name || meta.email || id,
    subtitle: raw.subtitle || meta.email || meta.joinCode || meta.code || '',
    instituteId:
      raw.instituteId ||
      meta.instituteId ||
      (type === 'institute' ? String(raw.entityId || raw.rawId || id.replace(/^institute:/, '')) : ''),
    status: getNodeStatus({ ...raw, type, meta }),
    meta,
  };
};

export default function OrgGraphExplorer({
  graph = { nodes: [], edges: [], summary: {} },
  loading = false,
  mode = 'admin',
  onRefresh,
  onNodeAction,
  onCreateMember,
  availableTeachers = [],
  availableClassrooms = [],
}) {
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [zoom, setZoom] = useState(1);
  const [collapsedIds, setCollapsedIds] = useState(() => new Set());
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);

  useEffect(() => {
    if (!selectedNodeId) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setSelectedNodeId(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedNodeId]);
  const [paneMessage, setPaneMessage] = useState(null);

  const [lanUrlDraft, setLanUrlDraft] = useState('');
  const [newPasswordDraft, setNewPasswordDraft] = useState('');
  const [reassignTeacherId, setReassignTeacherId] = useState('');
  const [quickMemberRole, setQuickMemberRole] = useState('teacher');
  const [quickMemberName, setQuickMemberName] = useState('');
  const [quickMemberEmail, setQuickMemberEmail] = useState('');
  const [quickMemberPassword, setQuickMemberPassword] = useState('');
  const [quickMemberClassId, setQuickMemberClassId] = useState('');

  const normalized = useMemo(() => {
    const rawNodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
    const rawEdges = Array.isArray(graph?.edges) ? graph.edges : [];
    const nodes = rawNodes.map(normalizeNode);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const edges = rawEdges
      .map((e, i) => ({
        id: e.id || `${e.source || e.from}->${e.target || e.to}-${i}`,
        source: String(e.source || e.from),
        target: String(e.target || e.to),
        label: e.label || '',
      }))
      .filter((e) => byId.has(e.source) && byId.has(e.target));

    const childrenByParent = new Map();
    for (const edge of edges) {
      if (!childrenByParent.has(edge.source)) childrenByParent.set(edge.source, []);
      childrenByParent.get(edge.source).push(edge.target);
    }

    return { nodes, byId, edges, childrenByParent };
  }, [graph]);

  const toggleCollapse = (nodeId, e) => {
    if (e) e.stopPropagation();
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const selectNode = (node) => {
    setSelectedNodeId(node.id);
    setPaneMessage(null);
    setNewPasswordDraft('');
    setLanUrlDraft(node.meta?.lanServerUrl || node.lanServerUrl || '');
    setReassignTeacherId(String(node.meta?.teacherId || node.teacherId || ''));
    setQuickMemberClassId(node.type === 'classroom' ? node.entityId : '');
    setQuickMemberRole(
      node.type === 'classroom' || node.type === 'teacher'
        ? 'student'
        : mode === 'admin'
          ? 'manager'
          : 'teacher',
    );
    setQuickMemberName('');
    setQuickMemberEmail('');
    setQuickMemberPassword('');
  };

  const layout = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matchesFilter = (node) => {
      if (roleFilter !== 'all' && node.type !== roleFilter) return false;
      if (statusFilter !== 'all' && node.status !== statusFilter) return false;
      if (q) {
        const hay = `${node.label} ${node.subtitle} ${node.type} ${node.status}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    };

    const hiddenByCollapse = new Set();
    const markDescendantsHidden = (nodeId) => {
      const kids = normalized.childrenByParent.get(nodeId) || [];
      for (const kidId of kids) {
        if (!hiddenByCollapse.has(kidId)) {
          hiddenByCollapse.add(kidId);
          markDescendantsHidden(kidId);
        }
      }
    };
    for (const cid of collapsedIds) markDescendantsHidden(cid);

    const visibleNodes = normalized.nodes.filter((n) => !hiddenByCollapse.has(n.id) && matchesFilter(n));
    const visibleSet = new Set(visibleNodes.map((n) => n.id));
    const visibleEdges = normalized.edges.filter((e) => visibleSet.has(e.source) && visibleSet.has(e.target));

    const cols = [[], [], [], []];
    for (const node of visibleNodes) {
      const colIdx = NODE_TYPE_META[node.type]?.column ?? 3;
      cols[colIdx].push(node);
    }

    const maxRows = Math.max(1, ...cols.map((c) => c.length));
    const totalHeight = PADDING * 2 + maxRows * NODE_HEIGHT + Math.max(0, maxRows - 1) * ROW_GAP;
    const totalWidth = PADDING * 2 + cols.length * NODE_WIDTH + (cols.length - 1) * COL_GAP;

    const positions = new Map();
    cols.forEach((colNodes, colIdx) => {
      const colHeight = colNodes.length * NODE_HEIGHT + Math.max(0, colNodes.length - 1) * ROW_GAP;
      const startY = Math.max(PADDING, (totalHeight - colHeight) / 2);
      const x = PADDING + colIdx * (NODE_WIDTH + COL_GAP);
      colNodes.forEach((node, rowIdx) => {
        positions.set(node.id, { x, y: startY + rowIdx * (NODE_HEIGHT + ROW_GAP) });
      });
    });

    return {
      visibleNodes,
      visibleEdges,
      positions,
      width: Math.max(totalWidth, 1000),
      height: Math.max(totalHeight, 460),
    };
  }, [normalized, search, roleFilter, statusFilter, collapsedIds]);

  const selectedNode = selectedNodeId ? normalized.byId.get(selectedNodeId) : null;

  const teacherOptions = useMemo(() => {
    if (availableTeachers.length > 0) return availableTeachers;
    return normalized.nodes
      .filter((n) => n.type === 'teacher')
      .map((n) => ({ _id: n.entityId, name: n.label, email: n.subtitle }));
  }, [availableTeachers, normalized.nodes]);

  const classroomOptions = useMemo(() => {
    if (availableClassrooms.length > 0) return availableClassrooms;
    return normalized.nodes
      .filter((n) => n.type === 'classroom')
      .map((n) => ({ _id: n.entityId, name: n.label }));
  }, [availableClassrooms, normalized.nodes]);

  const runAction = async (payload, okMessage) => {
    if (!selectedNode || !onNodeAction) return;
    setActionBusy(true);
    setPaneMessage(null);
    try {
      await onNodeAction(selectedNode, payload);
      setPaneMessage({ ok: true, text: okMessage });
      if (payload.newPassword) setNewPasswordDraft('');
    } catch (err) {
      setPaneMessage({ ok: false, text: err.message || 'Action failed.' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleQuickCreateMember = async (e) => {
    e.preventDefault();
    if (!selectedNode || !onCreateMember) return;
    if (!quickMemberName.trim() || !quickMemberEmail.trim()) {
      setPaneMessage({ ok: false, text: 'Name and email are required.' });
      return;
    }
    setActionBusy(true);
    setPaneMessage(null);
    try {
      await onCreateMember(quickMemberRole, selectedNode.instituteId, {
        name: quickMemberName.trim(),
        email: quickMemberEmail.trim(),
        ...(quickMemberPassword ? { password: quickMemberPassword } : {}),
        ...(quickMemberRole === 'student' && quickMemberClassId ? { classroomId: quickMemberClassId } : {}),
      });
      setPaneMessage({ ok: true, text: `${quickMemberRole} added to institute.` });
      setQuickMemberName('');
      setQuickMemberEmail('');
      setQuickMemberPassword('');
    } catch (err) {
      setPaneMessage({ ok: false, text: err.message || 'Failed to add member.' });
    } finally {
      setActionBusy(false);
    }
  };

  const summary = graph?.summary || {};

  return (
    <div data-testid="org-graph-explorer" role="region" aria-label="Organization relationship graph" className="og-root">
      {/* Toolbar */}
      <div className="og-toolbar" role="toolbar" aria-label="Graph controls">
        <div className="og-toolbar-left">
          <div className="og-search-wrap">
            <Search className="og-search-icon" aria-hidden="true" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search nodes..."
              aria-label="Search graph nodes"
              data-testid="graph-search-input"
              className="og-input og-search-input"
            />
          </div>

          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            aria-label="Filter by role"
            data-testid="graph-role-filter"
            className="og-select"
          >
            <option value="all">All types</option>
            <option value="institute">Institutes</option>
            {mode === 'admin' && <option value="manager">Managers</option>}
            <option value="teacher">Teachers</option>
            <option value="classroom">Classrooms</option>
            <option value="student">Students</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
            data-testid="graph-status-filter"
            className="og-select"
          >
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="online">Online</option>
            <option value="offline">Offline</option>
            <option value="suspended">Suspended</option>
            <option value="blocked">Blocked</option>
            <option value="archived">Archived</option>
          </select>
        </div>

        <div className="og-toolbar-right">
          <div className="og-stats">
            <span>{summary.institutes ?? normalized.nodes.filter((n) => n.type === 'institute').length} inst</span>
            <span>•</span>
            <span>{summary.teachers ?? normalized.nodes.filter((n) => n.type === 'teacher').length} teachers</span>
            <span>•</span>
            <span>{summary.classrooms ?? normalized.nodes.filter((n) => n.type === 'classroom').length} classes</span>
            <span>•</span>
            <span>{summary.students ?? normalized.nodes.filter((n) => n.type === 'student').length} students</span>
          </div>

          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.1).toFixed(2))))}
            aria-label="Zoom out"
            className="og-icon-btn"
          >
            <ZoomOut size={15} />
          </button>
          <span className="og-zoom-label">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.1).toFixed(2))))}
            aria-label="Zoom in"
            className="og-icon-btn"
          >
            <ZoomIn size={15} />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setCollapsedIds(new Set());
            }}
            aria-label="Reset view"
            className="og-icon-btn"
          >
            <RotateCcw size={15} />
          </button>
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              aria-label="Refresh graph"
              className="og-icon-btn"
            >
              <RefreshCw size={15} className={loading ? 'ad-spin' : ''} />
            </button>
          )}
        </div>
      </div>

      {/* Main split */}
      <div className="og-body">
        <div className="og-canvas">
          {layout.visibleNodes.length === 0 ? (
            <div className="og-empty">
              {loading ? 'Loading relationship graph...' : 'No nodes match the current filters.'}
            </div>
          ) : (
            <div
              style={{
                width: layout.width * zoom,
                height: layout.height * zoom,
                position: 'relative',
              }}
            >
              <div
                style={{
                  width: layout.width,
                  height: layout.height,
                  transform: `scale(${zoom})`,
                  transformOrigin: 'top left',
                  position: 'relative',
                }}
              >
                <svg
                  width={layout.width}
                  height={layout.height}
                  style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
                  aria-hidden="true"
                >
                  {layout.visibleEdges.map((edge) => {
                    const from = layout.positions.get(edge.source);
                    const to = layout.positions.get(edge.target);
                    if (!from || !to) return null;
                    const x1 = from.x + NODE_WIDTH;
                    const y1 = from.y + NODE_HEIGHT / 2;
                    const x2 = to.x;
                    const y2 = to.y + NODE_HEIGHT / 2;
                    const dx = Math.max(40, Math.abs(x2 - x1) * 0.5);
                    const highlighted =
                      selectedNodeId && (edge.source === selectedNodeId || edge.target === selectedNodeId);
                    return (
                      <path
                        key={edge.id}
                        d={`M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`}
                        fill="none"
                        stroke={highlighted ? '#60a5fa' : '#334155'}
                        strokeWidth={highlighted ? 2.4 : 1.5}
                        strokeOpacity={highlighted ? 0.95 : 0.72}
                      />
                    );
                  })}
                </svg>

                {layout.visibleNodes.map((node) => {
                  const pos = layout.positions.get(node.id);
                  if (!pos) return null;
                  const meta = NODE_TYPE_META[node.type] || NODE_TYPE_META.student;
                  const Icon = meta.icon;
                  const childCount = (normalized.childrenByParent.get(node.id) || []).length;
                  const isCollapsed = collapsedIds.has(node.id);
                  const isSelected = selectedNodeId === node.id;

                  return (
                    <div
                      key={node.id}
                      role="button"
                      tabIndex={0}
                      data-testid={`graph-node-${node.id}`}
                      onClick={() => selectNode(node)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          selectNode(node);
                        }
                      }}
                      style={{
                        left: pos.x,
                        top: pos.y,
                        width: NODE_WIDTH,
                        height: NODE_HEIGHT,
                      }}
                      className={`og-node og-node--${node.type} ${isSelected ? 'is-selected' : ''}`}
                    >
                      <div className="og-node-top">
                        <div className="og-node-type-wrap">
                          <Icon size={14} style={{ color: meta.accent, flexShrink: 0 }} />
                          <span className={`og-type-badge og-type-badge--${node.type}`}>
                            {meta.label}
                          </span>
                        </div>
                        <span className={`og-status-pill ${statusPillModifier(node.status)}`}>
                          {node.status}
                        </span>
                      </div>

                      <div className="og-node-bottom">
                        <div className="og-node-titles">
                          <div className="og-node-title">{node.label}</div>
                          {node.subtitle && <div className="og-node-subtitle">{node.subtitle}</div>}
                        </div>
                        {childCount > 0 && (
                          <button
                            type="button"
                            data-testid={`graph-toggle-${node.id}`}
                            onClick={(e) => toggleCollapse(node.id, e)}
                            aria-label={isCollapsed ? `Expand ${node.label}` : `Collapse ${node.label}`}
                            className="og-toggle-btn"
                          >
                            {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                            {childCount}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Right-Hand Expandable Inspector & Actions Side Pane */}
        {selectedNode && (
          <aside data-testid="graph-inspector-pane" aria-label="Node inspector" className="og-inspector">
            <div className="og-inspector-head">
              <div style={{ minWidth: 0 }}>
                <span className={`og-type-badge og-type-badge--${selectedNode.type}`}>
                  {NODE_TYPE_META[selectedNode.type]?.label}
                </span>
                <h3 className="og-inspector-title">{selectedNode.label}</h3>
                {selectedNode.subtitle && <p className="og-inspector-sub">{selectedNode.subtitle}</p>}
              </div>
              <button
                type="button"
                onClick={() => setSelectedNodeId(null)}
                aria-label="Close inspector"
                className="og-icon-btn"
                style={{ width: 30, height: 30 }}
              >
                <X size={15} />
              </button>
            </div>

            <div className="og-row" style={{ fontSize: 12 }}>
              <span style={{ color: 'var(--ad-text-2, #94a3b8)' }}>Status:</span>
              <span className={`og-status-pill ${statusPillModifier(selectedNode.status)}`}>
                {selectedNode.status === 'online' && <Wifi size={11} style={{ marginRight: 4, verticalAlign: '-2px' }} />}
                {selectedNode.status === 'offline' && <WifiOff size={11} style={{ marginRight: 4, verticalAlign: '-2px' }} />}
                {selectedNode.status}
              </span>
            </div>

            {paneMessage && (
              <div
                data-testid="graph-pane-message"
                className={`og-msg ${paneMessage.ok ? 'og-msg--ok' : 'og-msg--err'}`}
              >
                {paneMessage.text}
              </div>
            )}

            {/* Institute actions */}
            {selectedNode.type === 'institute' && (
              <>
                <div className="og-inspector-section">
                  <label className="og-section-label">LAN Server URL</label>
                  <input
                    type="url"
                    value={lanUrlDraft}
                    onChange={(e) => setLanUrlDraft(e.target.value)}
                    placeholder="http://openhw-campus.local:5000"
                    aria-label="LAN server URL"
                    className="og-input"
                    style={{ width: '100%' }}
                  />
                  <div className="og-btn-row">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => runAction({ lanServerUrl: lanUrlDraft.trim() }, 'LAN server URL updated.')}
                      className="og-btn og-btn--primary"
                    >
                      Save URL
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => runAction({ rotateJoinCode: true }, 'Campus join code rotated.')}
                      className="og-btn og-btn--secondary"
                    >
                      Rotate Join Code
                    </button>
                  </div>
                </div>

                {onCreateMember && (
                  <form onSubmit={handleQuickCreateMember} className="og-inspector-section">
                    <div className="og-section-label">
                      <UserPlus size={14} /> Add Member
                    </div>
                    <select
                      value={quickMemberRole}
                      onChange={(e) => setQuickMemberRole(e.target.value)}
                      className="og-select"
                      style={{ width: '100%' }}
                    >
                      {mode === 'admin' && <option value="manager">Manager (institute_admin)</option>}
                      <option value="teacher">Teacher</option>
                      <option value="student">Student</option>
                    </select>
                    <input
                      type="text"
                      value={quickMemberName}
                      onChange={(e) => setQuickMemberName(e.target.value)}
                      placeholder="Full name"
                      className="og-input"
                      style={{ width: '100%' }}
                      required
                    />
                    <input
                      type="email"
                      value={quickMemberEmail}
                      onChange={(e) => setQuickMemberEmail(e.target.value)}
                      placeholder="email@school.edu"
                      className="og-input"
                      style={{ width: '100%' }}
                      required
                    />
                    <input
                      type="password"
                      value={quickMemberPassword}
                      onChange={(e) => setQuickMemberPassword(e.target.value)}
                      placeholder="Temp password (optional)"
                      className="og-input"
                      style={{ width: '100%' }}
                    />
                    {quickMemberRole === 'student' && classroomOptions.length > 0 && (
                      <select
                        value={quickMemberClassId}
                        onChange={(e) => setQuickMemberClassId(e.target.value)}
                        className="og-select"
                        style={{ width: '100%' }}
                      >
                        <option value="">No classroom yet</option>
                        {classroomOptions.map((c) => (
                          <option key={c._id || c.id} value={c._id || c.id}>{c.name}</option>
                        ))}
                      </select>
                    )}
                    <button type="submit" disabled={actionBusy} className="og-btn og-btn--success">
                      Add {quickMemberRole}
                    </button>
                  </form>
                )}
              </>
            )}

            {/* Manager / Teacher / Student actions */}
            {(selectedNode.type === 'manager' || selectedNode.type === 'teacher' || selectedNode.type === 'student') && (
              <>
                <div className="og-inspector-section">
                  <div className="og-section-label">Account Actions</div>
                  <div className="og-btn-row">
                    {selectedNode.type === 'teacher' && selectedNode.status === 'pending' && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => runAction({ status: 'active', isBlocked: false }, 'Teacher approved.')}
                        className="og-btn og-btn--success"
                      >
                        Approve
                      </button>
                    )}

                    {selectedNode.status !== 'suspended' && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        data-testid="graph-action-suspend"
                        onClick={() => runAction({ status: 'suspended' }, `${selectedNode.type} suspended.`)}
                        className="og-btn og-btn--warn"
                      >
                        <Lock size={13} /> Suspend
                      </button>
                    )}

                    {selectedNode.status !== 'blocked' && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => runAction({ isBlocked: true, status: 'blocked' }, `${selectedNode.type} blocked.`)}
                        className="og-btn og-btn--danger"
                      >
                        Block
                      </button>
                    )}

                    {(selectedNode.status === 'suspended' || selectedNode.status === 'blocked') && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        data-testid="graph-action-unlock"
                        onClick={() =>
                          runAction({ status: 'active', isBlocked: false, unlock: true }, `${selectedNode.type} reactivated.`)
                        }
                        className="og-btn og-btn--success"
                      >
                        <Unlock size={13} /> Reactivate / Unlock
                      </button>
                    )}
                  </div>
                </div>

                <div className="og-inspector-section">
                  <label className="og-section-label">
                    <KeyRound size={14} /> Reset Password
                  </label>
                  <div className="og-row">
                    <input
                      type="text"
                      value={newPasswordDraft}
                      onChange={(e) => setNewPasswordDraft(e.target.value)}
                      placeholder="New temp password"
                      aria-label="New temporary password"
                      className="og-input"
                      style={{ flex: 1, minWidth: 0 }}
                    />
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => {
                        const typed = newPasswordDraft.trim();
                        if (typed && typed.length < 8) {
                          setPaneMessage({ ok: false, text: 'Password must be at least 8 characters.' });
                          return;
                        }
                        const pw = typed || `OHW-${Math.random().toString(36).slice(2, 10)}`;
                        runAction({ newPassword: pw }, `Password reset to: ${pw}`);
                      }}
                      className="og-btn og-btn--primary"
                    >
                      Reset
                    </button>
                  </div>
                </div>

                {selectedNode.type === 'teacher' && onCreateMember && (
                  <form onSubmit={handleQuickCreateMember} className="og-inspector-section">
                    <div className="og-section-label">Add Student to Institute</div>
                    <input
                      type="text"
                      value={quickMemberName}
                      onChange={(e) => setQuickMemberName(e.target.value)}
                      placeholder="Student name"
                      className="og-input"
                      style={{ width: '100%' }}
                      required
                    />
                    <input
                      type="email"
                      value={quickMemberEmail}
                      onChange={(e) => setQuickMemberEmail(e.target.value)}
                      placeholder="student@school.edu"
                      className="og-input"
                      style={{ width: '100%' }}
                      required
                    />
                    {classroomOptions.length > 0 && (
                      <select
                        value={quickMemberClassId}
                        onChange={(e) => setQuickMemberClassId(e.target.value)}
                        className="og-select"
                        style={{ width: '100%' }}
                      >
                        <option value="">Select classroom (optional)</option>
                        {classroomOptions.map((c) => (
                          <option key={c._id || c.id} value={c._id || c.id}>{c.name}</option>
                        ))}
                      </select>
                    )}
                    <button
                      type="submit"
                      disabled={actionBusy}
                      onClick={() => setQuickMemberRole('student')}
                      className="og-btn og-btn--success"
                    >
                      Add Student
                    </button>
                  </form>
                )}
              </>
            )}

            {/* Classroom actions */}
            {selectedNode.type === 'classroom' && (
              <>
                <div className="og-inspector-section">
                  <label className="og-section-label">Reassign Teacher</label>
                  <div className="og-row">
                    <select
                      value={reassignTeacherId}
                      onChange={(e) => setReassignTeacherId(e.target.value)}
                      aria-label="Reassign classroom teacher"
                      className="og-select"
                      style={{ flex: 1, minWidth: 0 }}
                    >
                      <option value="">Unassigned</option>
                      {teacherOptions.map((t) => (
                        <option key={t._id || t.id} value={t._id || t.id}>{t.name}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => runAction({ teacherId: reassignTeacherId || null }, 'Classroom teacher updated.')}
                      className="og-btn og-btn--primary"
                    >
                      Save
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() =>
                      runAction(
                        { archived: selectedNode.status !== 'archived' },
                        selectedNode.status === 'archived' ? 'Classroom restored.' : 'Classroom archived.',
                      )
                    }
                    className="og-btn og-btn--secondary"
                  >
                    <Archive size={14} />
                    {selectedNode.status === 'archived' ? 'Restore Classroom' : 'Archive Classroom'}
                  </button>
                </div>

                {onCreateMember && (
                  <form onSubmit={handleQuickCreateMember} className="og-inspector-section">
                    <div className="og-section-label">Enroll New Student</div>
                    <input
                      type="text"
                      value={quickMemberName}
                      onChange={(e) => setQuickMemberName(e.target.value)}
                      placeholder="Student name"
                      className="og-input"
                      style={{ width: '100%' }}
                      required
                    />
                    <input
                      type="email"
                      value={quickMemberEmail}
                      onChange={(e) => setQuickMemberEmail(e.target.value)}
                      placeholder="student@school.edu"
                      className="og-input"
                      style={{ width: '100%' }}
                      required
                    />
                    <button
                      type="submit"
                      disabled={actionBusy}
                      onClick={() => {
                        setQuickMemberRole('student');
                        setQuickMemberClassId(selectedNode.entityId);
                      }}
                      className="og-btn og-btn--success"
                    >
                      Enroll Student
                    </button>
                  </form>
                )}
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
