import React, { useMemo, useState } from 'react';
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

const NODE_TYPE_META = {
  institute: {
    label: 'Institute',
    icon: Building2,
    border: 'border-blue-500/50',
    badge: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
    accent: '#3b82f6',
    column: 0,
  },
  manager: {
    label: 'Manager',
    icon: ShieldCheck,
    border: 'border-violet-500/50',
    badge: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
    accent: '#8b5cf6',
    column: 1,
  },
  teacher: {
    label: 'Teacher',
    icon: Users,
    border: 'border-cyan-500/50',
    badge: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    accent: '#06b6d4',
    column: 1,
  },
  classroom: {
    label: 'Classroom',
    icon: BookOpen,
    border: 'border-amber-500/50',
    badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    accent: '#f59e0b',
    column: 2,
  },
  student: {
    label: 'Student',
    icon: GraduationCap,
    border: 'border-emerald-500/50',
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    accent: '#10b981',
    column: 3,
  },
};

const NODE_WIDTH = 224;
const NODE_HEIGHT = 76;
const COL_GAP = 86;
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

const statusPillClass = (status) => {
  if (status === 'active' || status === 'online' || status === 'approved') {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
  }
  if (status === 'pending') return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  if (status === 'suspended' || status === 'blocked' || status === 'archived') {
    return 'bg-red-500/15 text-red-300 border-red-500/30';
  }
  return 'bg-slate-700/60 text-slate-300 border-slate-600';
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
    instituteId: raw.instituteId || meta.instituteId || (type === 'institute' ? String(raw.entityId || raw.rawId || id.replace(/^institute:/, '')) : ''),
    status: getNodeStatus({ ...raw, type, meta }),
    meta,
  };
};

export default function OrgGraphExplorer({
  graph = { nodes: [], edges: [], summary: {} },
  loading = false,
  mode = 'admin', // 'admin' | 'institute'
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
  const [paneMessage, setPaneMessage] = useState(null);

  // Contextual pane inputs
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
        id: e.id || `${e.source}->${e.target}-${i}`,
        source: String(e.source || e.from),
        target: String(e.target || e.to),
        label: e.label || '',
      }))
      .filter((e) => byId.has(e.source) && byId.has(e.target));

    const childrenByParent = new Map();
    const parentsByChild = new Map();
    for (const edge of edges) {
      if (!childrenByParent.has(edge.source)) childrenByParent.set(edge.source, []);
      childrenByParent.get(edge.source).push(edge.target);
      if (!parentsByChild.has(edge.target)) parentsByChild.set(edge.target, []);
      parentsByChild.get(edge.target).push(edge.source);
    }

    return { nodes, byId, edges, childrenByParent, parentsByChild };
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
    setQuickMemberRole(node.type === 'classroom' || node.type === 'teacher' ? 'student' : mode === 'admin' ? 'manager' : 'teacher');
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
    for (const cid of collapsedIds) {
      markDescendantsHidden(cid);
    }

    const visibleNodes = normalized.nodes.filter((n) => !hiddenByCollapse.has(n.id) && matchesFilter(n));
    const visibleSet = new Set(visibleNodes.map((n) => n.id));
    const visibleEdges = normalized.edges.filter((e) => visibleSet.has(e.source) && visibleSet.has(e.target));

    // Group into columns by hierarchy level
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
        positions.set(node.id, {
          x,
          y: startY + rowIdx * (NODE_HEIGHT + ROW_GAP),
        });
      });
    });

    return {
      visibleNodes,
      visibleEdges,
      positions,
      width: Math.max(totalWidth, 960),
      height: Math.max(totalHeight, 340),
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
    <div data-testid="org-graph-explorer" className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden flex flex-col">
      {/* Toolbar */}
      <div className="p-4 border-b border-slate-800 flex flex-wrap items-center gap-3 justify-between">
        <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
          <div className="relative flex-1 max-w-xs">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search nodes..."
              data-testid="graph-search-input"
              className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>

          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            aria-label="Filter by role"
            data-testid="graph-role-filter"
            className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200"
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
            className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200"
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

        <div className="flex items-center gap-2">
          <div className="hidden xl:flex items-center gap-2 text-[11px] text-slate-400 mr-2">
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
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="text-xs font-mono text-slate-400 w-10 text-center">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.1).toFixed(2))))}
            aria-label="Zoom in"
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setCollapsedIds(new Set());
            }}
            aria-label="Reset view"
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              aria-label="Refresh graph"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>
      </div>

      {/* Main split: Graph Canvas + Expandable Inspector Side Pane */}
      <div className="flex flex-col lg:flex-row min-h-[420px]">
        <div className="flex-1 overflow-auto bg-[#060a12] relative">
          {layout.visibleNodes.length === 0 ? (
            <div className="h-[360px] flex items-center justify-center text-sm text-slate-500">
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
                {/* SVG Bezier Edges */}
                <svg
                  width={layout.width}
                  height={layout.height}
                  className="absolute inset-0 pointer-events-none"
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
                    const highlighted = selectedNodeId && (edge.source === selectedNodeId || edge.target === selectedNodeId);
                    const strokeColor = highlighted ? '#60a5fa' : '#334155';
                    return (
                      <path
                        key={edge.id}
                        d={`M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`}
                        fill="none"
                        stroke={strokeColor}
                        strokeWidth={highlighted ? 2.2 : 1.4}
                        strokeOpacity={highlighted ? 0.95 : 0.75}
                      />
                    );
                  })}
                </svg>

                {/* Node Cards */}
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
                      className={`absolute rounded-xl border bg-slate-900/95 px-3 py-2.5 flex flex-col justify-between transition-all cursor-pointer select-none ${
                        isSelected
                          ? 'ring-2 ring-blue-500 border-blue-400 shadow-lg shadow-blue-950/50'
                          : `${meta.border} hover:bg-slate-800/90`
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: meta.accent }} />
                          <span className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded border ${meta.badge}`}>
                            {meta.label}
                          </span>
                        </div>
                        <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full border ${statusPillClass(node.status)}`}>
                          {node.status}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-white truncate">{node.label}</div>
                          {node.subtitle && (
                            <div className="text-[10px] text-slate-400 truncate">{node.subtitle}</div>
                          )}
                        </div>
                        {childCount > 0 && (
                          <button
                            type="button"
                            data-testid={`graph-toggle-${node.id}`}
                            onClick={(e) => toggleCollapse(node.id, e)}
                            aria-label={isCollapsed ? `Expand ${node.label}` : `Collapse ${node.label}`}
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-300 shrink-0 cursor-pointer"
                          >
                            {isCollapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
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
          <aside
            data-testid="graph-inspector-pane"
            className="w-full lg:w-80 xl:w-96 border-t lg:border-t-0 lg:border-l border-slate-800 bg-slate-950/95 p-4 flex flex-col gap-4 overflow-y-auto max-h-[640px]"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <span className={`inline-block text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded border mb-1.5 ${NODE_TYPE_META[selectedNode.type]?.badge}`}>
                  {NODE_TYPE_META[selectedNode.type]?.label}
                </span>
                <h3 className="text-sm font-bold text-white truncate">{selectedNode.label}</h3>
                {selectedNode.subtitle && (
                  <p className="text-xs text-slate-400 truncate">{selectedNode.subtitle}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setSelectedNodeId(null)}
                aria-label="Close inspector"
                className="p-1 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-400">Status:</span>
              <span className={`px-2 py-0.5 rounded-full border font-medium ${statusPillClass(selectedNode.status)}`}>
                {selectedNode.status === 'online' && <Wifi className="w-3 h-3 inline mr-1" />}
                {selectedNode.status === 'offline' && <WifiOff className="w-3 h-3 inline mr-1" />}
                {selectedNode.status}
              </span>
            </div>

            {paneMessage && (
              <div
                data-testid="graph-pane-message"
                className={`px-3 py-2 rounded-lg text-xs border ${
                  paneMessage.ok
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-red-500/10 border-red-500/30 text-red-300'
                }`}
              >
                {paneMessage.text}
              </div>
            )}

            {/* ── INSTITUTE ACTIONS ── */}
            {selectedNode.type === 'institute' && (
              <div className="space-y-4">
                <div className="space-y-2 border-t border-slate-800 pt-3">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    LAN Server URL
                  </label>
                  <input
                    type="url"
                    value={lanUrlDraft}
                    onChange={(e) => setLanUrlDraft(e.target.value)}
                    placeholder="http://openhw-campus.local:5000"
                    className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => runAction({ lanServerUrl: lanUrlDraft.trim() }, 'LAN server URL updated.')}
                      className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
                    >
                      Save URL
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => runAction({ rotateJoinCode: true }, 'Campus join code rotated.')}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs cursor-pointer"
                    >
                      Rotate Join Code
                    </button>
                  </div>
                </div>

                {onCreateMember && (
                  <form onSubmit={handleQuickCreateMember} className="space-y-2 border-t border-slate-800 pt-3">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      <UserPlus className="w-3.5 h-3.5" />
                      Add Member
                    </div>
                    <select
                      value={quickMemberRole}
                      onChange={(e) => setQuickMemberRole(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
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
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      required
                    />
                    <input
                      type="email"
                      value={quickMemberEmail}
                      onChange={(e) => setQuickMemberEmail(e.target.value)}
                      placeholder="email@school.edu"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      required
                    />
                    <input
                      type="password"
                      value={quickMemberPassword}
                      onChange={(e) => setQuickMemberPassword(e.target.value)}
                      placeholder="Temp password (optional)"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                    />
                    {quickMemberRole === 'student' && classroomOptions.length > 0 && (
                      <select
                        value={quickMemberClassId}
                        onChange={(e) => setQuickMemberClassId(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      >
                        <option value="">No classroom yet</option>
                        {classroomOptions.map((c) => (
                          <option key={c._id || c.id} value={c._id || c.id}>{c.name}</option>
                        ))}
                      </select>
                    )}
                    <button
                      type="submit"
                      disabled={actionBusy}
                      className="w-full py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
                    >
                      Add {quickMemberRole}
                    </button>
                  </form>
                )}
              </div>
            )}

            {/* ── MANAGER / TEACHER / STUDENT ACTIONS ── */}
            {(selectedNode.type === 'manager' || selectedNode.type === 'teacher' || selectedNode.type === 'student') && (
              <div className="space-y-4 border-t border-slate-800 pt-3">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Account Actions
                </div>
                <div className="flex flex-wrap gap-2">
                  {selectedNode.type === 'teacher' && selectedNode.status === 'pending' && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => runAction({ status: 'active', isBlocked: false }, 'Teacher approved.')}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-300 text-xs cursor-pointer"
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
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/30 text-amber-300 text-xs cursor-pointer"
                    >
                      <Lock className="w-3 h-3" />
                      Suspend
                    </button>
                  )}

                  {selectedNode.status !== 'blocked' && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => runAction({ isBlocked: true, status: 'blocked' }, `${selectedNode.type} blocked.`)}
                      className="px-3 py-1.5 rounded-lg bg-red-600/20 hover:bg-red-600/30 border border-red-500/30 text-red-300 text-xs cursor-pointer"
                    >
                      Block
                    </button>
                  )}

                  {(selectedNode.status === 'suspended' || selectedNode.status === 'blocked') && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      data-testid="graph-action-unlock"
                      onClick={() => runAction({ status: 'active', isBlocked: false, unlock: true }, `${selectedNode.type} reactivated.`)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-300 text-xs cursor-pointer"
                    >
                      <Unlock className="w-3 h-3" />
                      Reactivate / Unlock
                    </button>
                  )}
                </div>

                <div className="space-y-2 border-t border-slate-800 pt-3">
                  <label className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    <KeyRound className="w-3.5 h-3.5" />
                    Reset Password
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newPasswordDraft}
                      onChange={(e) => setNewPasswordDraft(e.target.value)}
                      placeholder="New temp password"
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => {
                        const pw = newPasswordDraft.trim() || `OHW-${Math.random().toString(36).slice(2, 10)}`;
                        runAction({ newPassword: pw }, `Password reset to: ${pw}`);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>
                </div>

                {selectedNode.type === 'teacher' && onCreateMember && (
                  <form onSubmit={handleQuickCreateMember} className="space-y-2 border-t border-slate-800 pt-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Add Student to Institute
                    </div>
                    <input
                      type="text"
                      value={quickMemberName}
                      onChange={(e) => setQuickMemberName(e.target.value)}
                      placeholder="Student name"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      required
                    />
                    <input
                      type="email"
                      value={quickMemberEmail}
                      onChange={(e) => setQuickMemberEmail(e.target.value)}
                      placeholder="student@school.edu"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      required
                    />
                    {classroomOptions.length > 0 && (
                      <select
                        value={quickMemberClassId}
                        onChange={(e) => setQuickMemberClassId(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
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
                      className="w-full py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
                    >
                      Add Student
                    </button>
                  </form>
                )}
              </div>
            )}

            {/* ── CLASSROOM ACTIONS ── */}
            {selectedNode.type === 'classroom' && (
              <div className="space-y-4 border-t border-slate-800 pt-3">
                <div className="space-y-2">
                  <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Reassign Teacher
                  </label>
                  <div className="flex gap-2">
                    <select
                      value={reassignTeacherId}
                      onChange={(e) => setReassignTeacherId(e.target.value)}
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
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
                      className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
                    >
                      Save
                    </button>
                  </div>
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
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5" />
                  {selectedNode.status === 'archived' ? 'Restore Classroom' : 'Archive Classroom'}
                </button>

                {onCreateMember && (
                  <form onSubmit={handleQuickCreateMember} className="space-y-2 border-t border-slate-800 pt-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Enroll New Student
                    </div>
                    <input
                      type="text"
                      value={quickMemberName}
                      onChange={(e) => setQuickMemberName(e.target.value)}
                      placeholder="Student name"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      required
                    />
                    <input
                      type="email"
                      value={quickMemberEmail}
                      onChange={(e) => setQuickMemberEmail(e.target.value)}
                      placeholder="student@school.edu"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      required
                    />
                    <button
                      type="submit"
                      disabled={actionBusy}
                      onClick={() => {
                        setQuickMemberRole('student');
                        setQuickMemberClassId(selectedNode.entityId);
                      }}
                      className="w-full py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
                    >
                      Enroll Student
                    </button>
                  </form>
                )}
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
