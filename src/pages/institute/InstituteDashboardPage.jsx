import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Building2,
  LayoutDashboard,
  Server,
  Users,
  GraduationCap,
  BookOpen,
  Settings,
  LogOut,
  RefreshCw,
  Copy,
  Check,
  Eye,
  EyeOff,
  Search,
  Upload,
  Wifi,
  WifiOff,
  ShieldAlert,
  GitBranch,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import OrgGraphExplorer from '../../components/institute/OrgGraphExplorer.jsx';
import {
  getInstituteOverview,
  getInstituteCampus,
  updateInstituteCampus,
  testCampusConnection,
  getInstituteTeachers,
  createInstituteTeacher,
  updateInstituteTeacher,
  getInstituteStudents,
  bulkImportInstituteStudents,
  updateInstituteStudent,
  getInstituteClassrooms,
  updateInstituteClassroom,
  getInstituteSettings,
  updateInstituteSettings,
  getInstituteGraph,
  parseStudentCsv,
} from '../../services/instituteService.js';

const TABS = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'graph', label: 'Org Graph', icon: GitBranch },
  { id: 'campus', label: 'Campus Box & LAN Server', icon: Server },
  { id: 'teachers', label: 'Teachers', icon: Users },
  { id: 'students', label: 'Students', icon: GraduationCap },
  { id: 'classrooms', label: 'Classrooms', icon: BookOpen },
  { id: 'settings', label: 'Settings & Policies', icon: Settings },
];

const isCampusOnline = (lastSeenAt) => {
  if (!lastSeenAt) return false;
  const ts = new Date(lastSeenAt).getTime();
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts < 5 * 60 * 1000;
};

const statusBadgeClass = (status) => {
  const s = String(status || 'active').toLowerCase();
  if (s === 'active' || s === 'approved') return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
  if (s === 'pending') return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  if (s === 'suspended' || s === 'blocked' || s === 'archived') return 'bg-red-500/15 text-red-300 border-red-500/30';
  return 'bg-slate-700/50 text-slate-300 border-slate-600';
};

export default function InstituteDashboardPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState('overview');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  // Overview state
  const [overview, setOverview] = useState(null);

  // Campus state
  const [campus, setCampus] = useState({
    lanServerUrl: '',
    campusJoinCode: '',
    campusSyncToken: '',
    campusLastSeenAt: null,
  });
  const [lanUrlInput, setLanUrlInput] = useState('');
  const [showSyncToken, setShowSyncToken] = useState(false);
  const [copiedField, setCopiedField] = useState('');
  const [testResult, setTestResult] = useState(null);
  const [testingConn, setTestingConn] = useState(false);

  // Teachers state
  const [teachers, setTeachers] = useState([]);
  const [newTeacher, setNewTeacher] = useState({ name: '', email: '', password: '' });

  // Students state
  const [students, setStudents] = useState([]);
  const [studentSearch, setStudentSearch] = useState('');
  const [studentStatusFilter, setStudentStatusFilter] = useState('all');
  const [csvText, setCsvText] = useState('');
  const [importSummary, setImportSummary] = useState('');

  // Classrooms state
  const [classrooms, setClassrooms] = useState([]);

  // Org Graph state
  const [orgGraph, setOrgGraph] = useState({ nodes: [], edges: [], summary: {} });

  // Settings state
  const [settingsForm, setSettingsForm] = useState({
    name: '',
    domain: '',
    policies: {
      requireCampusLan: false,
      allowPublicSharing: true,
      requireEmailOtp: true,
    },
  });

  const notify = (msg) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? '' : prev)), 4000);
  };

  const loadOverview = useCallback(async () => {
    const data = await getInstituteOverview();
    setOverview(data);
  }, []);

  const loadCampus = useCallback(async () => {
    const data = await getInstituteCampus();
    const info = data.campus || data.institute || data;
    setCampus(info);
    setLanUrlInput(info.lanServerUrl || '');
  }, []);

  const loadTeachers = useCallback(async () => {
    const data = await getInstituteTeachers();
    setTeachers(data.teachers || []);
  }, []);

  const loadStudents = useCallback(async (search = studentSearch, status = studentStatusFilter) => {
    const data = await getInstituteStudents({ search, status });
    setStudents(data.students || []);
  }, [studentSearch, studentStatusFilter]);

  const loadClassrooms = useCallback(async () => {
    const [classRes, teacherRes] = await Promise.all([
      getInstituteClassrooms(),
      getInstituteTeachers().catch(() => ({ teachers: [] })),
    ]);
    setClassrooms(classRes.classrooms || []);
    if (teacherRes.teachers?.length) {
      setTeachers(teacherRes.teachers);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    const data = await getInstituteSettings();
    const inst = data.institute || data.settings || data;
    setSettingsForm({
      name: inst.name || '',
      domain: inst.domain || '',
      policies: {
        requireCampusLan: Boolean(inst.policies?.requireCampusLan),
        allowPublicSharing: inst.policies?.allowPublicSharing !== false,
        requireEmailOtp: inst.policies?.requireEmailOtp !== false,
      },
    });
  }, []);

  const loadGraph = useCallback(async () => {
    const [graphRes, teacherRes, classRes] = await Promise.all([
      getInstituteGraph(),
      getInstituteTeachers().catch(() => ({ teachers: [] })),
      getInstituteClassrooms().catch(() => ({ classrooms: [] })),
    ]);
    setOrgGraph(graphRes || { nodes: [], edges: [], summary: {} });
    if (teacherRes.teachers?.length) setTeachers(teacherRes.teachers);
    if (classRes.classrooms?.length) setClassrooms(classRes.classrooms);
  }, []);

  const refreshActiveTab = useCallback(async (tabId = activeTab) => {
    setError('');
    setLoading(true);
    try {
      if (tabId === 'overview') await loadOverview();
      else if (tabId === 'graph') await loadGraph();
      else if (tabId === 'campus') await loadCampus();
      else if (tabId === 'teachers') await loadTeachers();
      else if (tabId === 'students') await loadStudents();
      else if (tabId === 'classrooms') await loadClassrooms();
      else if (tabId === 'settings') await loadSettings();
    } catch (err) {
      setError(err.message || 'Failed to load data.');
    } finally {
      setLoading(false);
    }
  }, [activeTab, loadOverview, loadGraph, loadCampus, loadTeachers, loadStudents, loadClassrooms, loadSettings]);

  useEffect(() => {
    refreshActiveTab(activeTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const handleLogout = async () => {
    await logout();
    navigate('/institute/login', { replace: true });
  };

  const copyValue = async (key, value) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(key);
      setTimeout(() => setCopiedField(''), 2000);
    } catch {
      notify('Copy failed — please select and copy manually.');
    }
  };

  // ── Campus actions ────────────────────────────────────────────────────────
  const handleSaveLanUrl = async (e) => {
    e.preventDefault();
    setError('');
    try {
      const res = await updateInstituteCampus({ lanServerUrl: lanUrlInput.trim() });
      const info = res.campus || res.institute || res;
      setCampus((prev) => ({ ...prev, ...info }));
      setLanUrlInput(info.lanServerUrl ?? lanUrlInput.trim());
      notify('LAN Server URL saved — inherited by all institute classrooms.');
    } catch (err) {
      setError(err.message);
    }
  };

  const handleRotateJoinCode = async () => {
    setError('');
    try {
      const res = await updateInstituteCampus({ rotateJoinCode: true });
      const info = res.campus || res.institute || res;
      setCampus((prev) => ({ ...prev, ...info }));
      notify('6-digit Campus Join Code rotated.');
    } catch (err) {
      setError(err.message);
    }
  };

  const handleRotateSyncToken = async () => {
    setError('');
    try {
      const res = await updateInstituteCampus({ rotateSyncToken: true });
      const info = res.campus || res.institute || res;
      setCampus((prev) => ({ ...prev, ...info }));
      notify('Campus Sync Token rotated.');
    } catch (err) {
      setError(err.message);
    }
  };

  const handleTestConnection = async () => {
    setTestResult(null);
    setTestingConn(true);
    try {
      const result = await testCampusConnection(lanUrlInput);
      setTestResult({ ok: true, message: `Connected (${result.latencyMs}ms) — ${result.url}` });
    } catch (err) {
      setTestResult({ ok: false, message: err.message || 'Connection failed' });
    } finally {
      setTestingConn(false);
    }
  };

  // ── Teacher actions ───────────────────────────────────────────────────────
  const handleAddTeacher = async (e) => {
    e.preventDefault();
    setError('');
    if (!newTeacher.name.trim() || !newTeacher.email.trim()) {
      setError('Teacher name and email are required.');
      return;
    }
    try {
      await createInstituteTeacher({
        name: newTeacher.name.trim(),
        email: newTeacher.email.trim(),
        ...(newTeacher.password ? { password: newTeacher.password } : {}),
      });
      setNewTeacher({ name: '', email: '', password: '' });
      await loadTeachers();
      notify('Teacher invited/added.');
    } catch (err) {
      setError(err.message);
    }
  };

  const handleTeacherAction = async (teacherId, payload, label) => {
    setError('');
    try {
      await updateInstituteTeacher(teacherId, payload);
      await loadTeachers();
      notify(`Teacher ${label}.`);
    } catch (err) {
      setError(err.message);
    }
  };

  // ── Student actions ───────────────────────────────────────────────────────
  const handleStudentFilterSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await loadStudents(studentSearch, studentStatusFilter);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleCsvFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
  };

  const handleBulkImport = async (e) => {
    e.preventDefault();
    setError('');
    setImportSummary('');
    const rows = parseStudentCsv(csvText);
    if (rows.length === 0) {
      setError('No valid student rows found. Expected CSV: name,email,password');
      return;
    }
    try {
      const res = await bulkImportInstituteStudents(rows);
      const count = res.createdCount ?? res.importedCount ?? res.created?.length ?? rows.length;
      const skipped = res.skippedCount ? ` (${res.skippedCount} skipped)` : '';
      setImportSummary(`Imported ${count} student row(s)${skipped}.`);
      setCsvText('');
      await loadStudents();
      notify(`Bulk imported ${count} student(s)${skipped}.`);
    } catch (err) {
      setError(err.message);
    }
  };

  const handleStudentAction = async (studentId, payload, label) => {
    setError('');
    try {
      const res = await updateInstituteStudent(studentId, payload);
      await loadStudents();
      if (res?.tempPassword) {
        notify(`Student ${label}. Temporary password: ${res.tempPassword}`);
      } else {
        notify(`Student ${label}.`);
      }
    } catch (err) {
      setError(err.message);
    }
  };

  // ── Classroom actions ─────────────────────────────────────────────────────
  const handleReassignTeacher = async (classId, teacherId) => {
    setError('');
    try {
      await updateInstituteClassroom(classId, { teacherId });
      await loadClassrooms();
      notify('Classroom teacher reassigned.');
    } catch (err) {
      setError(err.message);
    }
  };

  const handleToggleArchiveClassroom = async (cls) => {
    setError('');
    const nextArchived = !cls.archived && cls.status !== 'archived';
    try {
      await updateInstituteClassroom(cls._id || cls.id, {
        archived: nextArchived,
        status: nextArchived ? 'archived' : 'active',
      });
      await loadClassrooms();
      notify(nextArchived ? 'Classroom archived.' : 'Classroom restored.');
    } catch (err) {
      setError(err.message);
    }
  };

  // ── Settings actions ──────────────────────────────────────────────────────
  const handleSaveSettings = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await updateInstituteSettings(settingsForm);
      notify('Institute settings & policies saved.');
      await loadOverview().catch(() => {});
    } catch (err) {
      setError(err.message);
    }
  };

  const handleGraphNodeAction = async (node, payload) => {
    if (node.type === 'institute') {
      await updateInstituteCampus(payload);
    } else if (node.type === 'teacher') {
      await updateInstituteTeacher(node.entityId, payload);
    } else if (node.type === 'student') {
      await updateInstituteStudent(node.entityId, payload);
    } else if (node.type === 'classroom') {
      await updateInstituteClassroom(node.entityId, payload);
    }
    await loadGraph();
  };

  const handleGraphCreateMember = async (memberRole, _instId, payload) => {
    if (memberRole === 'teacher') {
      await createInstituteTeacher(payload);
    } else {
      await bulkImportInstituteStudents([payload]);
    }
    await loadGraph();
  };

  const instSummary = overview?.institute || overview || {};
  const counts = overview?.counts || overview?.stats || {};
  const seatLimit = instSummary.seatLimit || overview?.seatLimit || { teachers: 0, students: 0 };
  const teacherCount = counts.teachers ?? teachers.length ?? 0;
  const studentCount = counts.students ?? students.length ?? 0;
  const classroomCount = counts.classrooms ?? classrooms.length ?? 0;
  const campusOnline = Boolean(
    instSummary.campusOnline ??
      overview?.campusOnline ??
      campus.online ??
      isCampusOnline(instSummary.campusLastSeenAt || campus.campusLastSeenAt),
  );

  const teacherPct = seatLimit.teachers > 0 ? Math.min(100, Math.round((teacherCount / seatLimit.teachers) * 100)) : 0;
  const studentPct = seatLimit.students > 0 ? Math.min(100, Math.round((studentCount / seatLimit.students) * 100)) : 0;

  return (
    <div className="min-h-screen bg-[#070b14] text-slate-100">
      {/* Header */}
      <header className="border-b border-slate-800 bg-slate-900/80 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/25 flex items-center justify-center">
              <Building2 className="w-5 h-5 text-blue-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold text-white">
                  {instSummary.name || 'Institute Admin Console'}
                </h1>
                {instSummary.code && (
                  <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-blue-300">
                    {instSummary.code}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400">
                School IT Manager Portal • {user?.email || 'institute_admin'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => refreshActiveTab(activeTab)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleLogout}
              data-testid="institute-logout-btn"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-xs font-medium text-red-300 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>

        {/* 6-Tab Navigation */}
        <nav className="max-w-7xl mx-auto px-6 flex gap-1 overflow-x-auto" aria-label="Institute Dashboard Tabs">
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`institute-tab-${id}`}
                onClick={() => setActiveTab(id)}
                className={`inline-flex items-center gap-2 px-4 py-3 text-sm font-medium border-b-2 whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'border-blue-500 text-blue-400'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="w-4 h-4" />
                {label}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-6 space-y-6">
        {error && (
          <div
            role="alert"
            data-testid="institute-dashboard-error"
            className="flex items-center gap-2 px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/30 text-red-300 text-sm"
          >
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {toast && (
          <div
            data-testid="institute-dashboard-toast"
            className="px-4 py-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-sm"
          >
            {toast}
          </div>
        )}

        {/* ─── TAB 1: OVERVIEW ───────────────────────────────────────────── */}
        {activeTab === 'overview' && (
          <section data-testid="institute-panel-overview" className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
                <div className="text-xs uppercase tracking-wider text-slate-400">Teachers</div>
                <div className="text-3xl font-bold text-white mt-2">{teacherCount}</div>
                <div className="text-xs text-slate-500 mt-1">
                  Seat limit: {seatLimit.teachers || 'Unlimited'}
                </div>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
                <div className="text-xs uppercase tracking-wider text-slate-400">Students</div>
                <div className="text-3xl font-bold text-white mt-2">{studentCount}</div>
                <div className="text-xs text-slate-500 mt-1">
                  Seat limit: {seatLimit.students || 'Unlimited'}
                </div>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
                <div className="text-xs uppercase tracking-wider text-slate-400">Classrooms</div>
                <div className="text-3xl font-bold text-white mt-2">{classroomCount}</div>
                <div className="text-xs text-slate-500 mt-1">Managed under institute</div>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
                <div className="text-xs uppercase tracking-wider text-slate-400">Campus Box</div>
                <div className="mt-2 flex items-center gap-2">
                  <span
                    data-testid="campus-status-badge"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${
                      campusOnline
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : 'bg-slate-800 text-slate-400 border-slate-700'
                    }`}
                  >
                    {campusOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                    {campusOnline ? 'Online' : 'Offline'}
                  </span>
                </div>
                <div className="text-xs text-slate-500 mt-2">
                  {instSummary.campusLastSeenAt
                    ? `Last seen: ${new Date(instSummary.campusLastSeenAt).toLocaleString()}`
                    : 'No heartbeat received yet'}
                </div>
              </div>
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-5">
              <h2 className="text-base font-semibold text-white">Seat Usage</h2>
              <div className="space-y-4">
                <div>
                  <div className="flex justify-between text-xs text-slate-400 mb-1.5">
                    <span>Teacher Seats</span>
                    <span>{teacherCount} / {seatLimit.teachers || '∞'}</span>
                  </div>
                  <div className="h-2.5 rounded-full bg-slate-800 overflow-hidden">
                    <div className="h-full bg-blue-500 rounded-full" style={{ width: `${teacherPct}%` }} />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-xs text-slate-400 mb-1.5">
                    <span>Student Seats</span>
                    <span>{studentCount} / {seatLimit.students || '∞'}</span>
                  </div>
                  <div className="h-2.5 rounded-full bg-slate-800 overflow-hidden">
                    <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${studentPct}%` }} />
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* ─── TAB 2: ORG GRAPH ──────────────────────────────────────────── */}
        {activeTab === 'graph' && (
          <section data-testid="institute-panel-graph">
            <OrgGraphExplorer
              graph={orgGraph}
              loading={loading}
              mode="institute"
              onRefresh={loadGraph}
              onNodeAction={handleGraphNodeAction}
              onCreateMember={handleGraphCreateMember}
              availableTeachers={teachers}
              availableClassrooms={classrooms}
            />
          </section>
        )}

        {/* ─── TAB 3: CAMPUS BOX & LAN SERVER ────────────────────────────── */}
        {activeTab === 'campus' && (
          <section data-testid="institute-panel-campus" className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <form onSubmit={handleSaveLanUrl} className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
              <h2 className="text-base font-semibold text-white">Campus LAN Server URL</h2>
              <p className="text-xs text-slate-400">
                All classrooms belonging to this institute inherit this LAN server URL unless overridden individually.
              </p>
              <input
                type="url"
                value={lanUrlInput}
                onChange={(e) => setLanUrlInput(e.target.value)}
                placeholder="http://openhw-campus.local:5000"
                data-testid="campus-lan-url-input"
                className="w-full px-3.5 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-sm focus:outline-none focus:border-blue-500"
              />
              <div className="flex flex-wrap gap-3">
                <button
                  type="submit"
                  data-testid="campus-save-url-btn"
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium cursor-pointer"
                >
                  Save LAN Server URL
                </button>
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testingConn}
                  data-testid="campus-test-conn-btn"
                  className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-sm font-medium cursor-pointer disabled:opacity-60"
                >
                  {testingConn ? 'Testing...' : 'Test Connection'}
                </button>
              </div>
              {testResult && (
                <div
                  data-testid="campus-test-result"
                  className={`px-3 py-2 rounded-lg text-xs border ${
                    testResult.ok
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                      : 'bg-red-500/10 border-red-500/30 text-red-300'
                  }`}
                >
                  {testResult.message}
                </div>
              )}
            </form>

            <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-5">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    6-Digit Campus Join Code
                  </span>
                  <button
                    type="button"
                    onClick={handleRotateJoinCode}
                    data-testid="campus-rotate-code-btn"
                    className="text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
                  >
                    Rotate Code
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <div
                    data-testid="campus-join-code"
                    className="flex-1 px-4 py-2.5 rounded-lg bg-slate-950 border border-slate-700 font-mono text-xl tracking-[0.35em] text-white"
                  >
                    {campus.campusJoinCode || '------'}
                  </div>
                  <button
                    type="button"
                    onClick={() => copyValue('code', campus.campusJoinCode)}
                    className="p-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
                    aria-label="Copy join code"
                  >
                    {copiedField === 'code' ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Campus Sync Token
                  </span>
                  <button
                    type="button"
                    onClick={handleRotateSyncToken}
                    data-testid="campus-rotate-token-btn"
                    className="text-xs text-blue-400 hover:text-blue-300 cursor-pointer"
                  >
                    Rotate Token
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <div
                    data-testid="campus-sync-token"
                    className="flex-1 px-4 py-2.5 rounded-lg bg-slate-950 border border-slate-700 font-mono text-xs text-slate-200 truncate"
                  >
                    {campus.campusSyncToken
                      ? showSyncToken
                        ? campus.campusSyncToken
                        : '••••••••••••••••••••••••'
                      : 'Not generated yet'}
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowSyncToken((v) => !v)}
                    className="p-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
                    aria-label="Toggle sync token visibility"
                  >
                    {showSyncToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => copyValue('token', campus.campusSyncToken)}
                    className="p-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
                    aria-label="Copy sync token"
                  >
                    {copiedField === 'token' ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* ─── TAB 3: TEACHERS ───────────────────────────────────────────── */}
        {activeTab === 'teachers' && (
          <section data-testid="institute-panel-teachers" className="space-y-6">
            <form onSubmit={handleAddTeacher} className="bg-slate-900 border border-slate-800 rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Teacher Name</label>
                <input
                  type="text"
                  value={newTeacher.name}
                  onChange={(e) => setNewTeacher((t) => ({ ...t, name: e.target.value }))}
                  placeholder="Dr. Ada Lovelace"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white"
                  required
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Email</label>
                <input
                  type="email"
                  value={newTeacher.email}
                  onChange={(e) => setNewTeacher((t) => ({ ...t, email: e.target.value }))}
                  placeholder="ada@school.edu"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white"
                  required
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Temp Password (optional)</label>
                <input
                  type="password"
                  value={newTeacher.password}
                  onChange={(e) => setNewTeacher((t) => ({ ...t, password: e.target.value }))}
                  placeholder="Auto-generated if blank"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white"
                />
              </div>
              <button
                type="submit"
                data-testid="add-teacher-btn"
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium cursor-pointer"
              >
                Invite / Add Teacher
              </button>
            </form>

            <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-950/60 text-xs uppercase text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Name</th>
                    <th className="px-4 py-3">Email</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {teachers.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                        No teachers found in this institute.
                      </td>
                    </tr>
                  ) : (
                    teachers.map((t) => {
                      const id = t._id || t.id;
                      const status = t.status || (t.isBlocked ? 'suspended' : 'active');
                      return (
                        <tr key={id} className="hover:bg-slate-800/40">
                          <td className="px-4 py-3 font-medium text-white">{t.name}</td>
                          <td className="px-4 py-3 text-slate-300">{t.email}</td>
                          <td className="px-4 py-3">
                            <span className={`px-2 py-0.5 rounded-full text-xs border ${statusBadgeClass(status)}`}>
                              {status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right space-x-2">
                            {status === 'pending' && (
                              <button
                                type="button"
                                onClick={() => handleTeacherAction(id, { status: 'active', action: 'approve' }, 'approved')}
                                className="px-2.5 py-1 rounded bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-300 text-xs cursor-pointer"
                              >
                                Approve
                              </button>
                            )}
                            {status !== 'suspended' && status !== 'blocked' ? (
                              <button
                                type="button"
                                onClick={() => handleTeacherAction(id, { status: 'suspended', isBlocked: true, action: 'suspend' }, 'suspended')}
                                className="px-2.5 py-1 rounded bg-red-600/20 hover:bg-red-600/30 border border-red-500/30 text-red-300 text-xs cursor-pointer"
                              >
                                Suspend
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleTeacherAction(id, { status: 'active', isBlocked: false, action: 'reactivate' }, 'reactivated')}
                                className="px-2.5 py-1 rounded bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 text-blue-300 text-xs cursor-pointer"
                              >
                                Reactivate
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* ─── TAB 4: STUDENTS ───────────────────────────────────────────── */}
        {activeTab === 'students' && (
          <section data-testid="institute-panel-students" className="space-y-6">
            <form onSubmit={handleBulkImport} className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white">Bulk CSV Import</h2>
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  Upload CSV
                  <input type="file" accept=".csv,text/csv" onChange={handleCsvFileUpload} className="hidden" />
                </label>
              </div>
              <textarea
                rows={3}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder={'name,email,password,grade\nGrace Hopper,grace@school.edu,TempPass123,10'}
                data-testid="student-csv-input"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 font-mono text-xs text-slate-100"
              />
              <div className="flex items-center gap-3">
                <button
                  type="submit"
                  data-testid="student-import-btn"
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer"
                >
                  Import Students
                </button>
                {importSummary && <span className="text-xs text-emerald-300">{importSummary}</span>}
              </div>
            </form>

            <form onSubmit={handleStudentFilterSubmit} className="flex flex-wrap gap-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={studentSearch}
                  onChange={(e) => setStudentSearch(e.target.value)}
                  placeholder="Search students by name or email..."
                  data-testid="student-search-input"
                  className="w-full pl-9 pr-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm text-white"
                />
              </div>
              <select
                value={studentStatusFilter}
                onChange={(e) => setStudentStatusFilter(e.target.value)}
                className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm text-slate-200"
              >
                <option value="all">All statuses</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sm text-white cursor-pointer"
              >
                Filter
              </button>
            </form>

            <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-950/60 text-xs uppercase text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Name</th>
                    <th className="px-4 py-3">Email</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {students.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                        No students found.
                      </td>
                    </tr>
                  ) : (
                    students.map((s) => {
                      const id = s._id || s.id;
                      const status = s.status || (s.isBlocked ? 'suspended' : 'active');
                      return (
                        <tr key={id} className="hover:bg-slate-800/40">
                          <td className="px-4 py-3 font-medium text-white">{s.name}</td>
                          <td className="px-4 py-3 text-slate-300">{s.email}</td>
                          <td className="px-4 py-3">
                            <span className={`px-2 py-0.5 rounded-full text-xs border ${statusBadgeClass(status)}`}>
                              {status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right space-x-2">
                            <button
                              type="button"
                              onClick={() => {
                                const tempPassword = `OHW-${Math.random().toString(36).slice(2, 10)}`;
                                handleStudentAction(id, { newPassword: tempPassword }, `password reset (temp: ${tempPassword})`);
                              }}
                              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs cursor-pointer"
                            >
                              Reset Password
                            </button>
                            <button
                              type="button"
                              onClick={() => handleStudentAction(id, { unlock: true, status: 'active' }, 'unlocked')}
                              className="px-2.5 py-1 rounded bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 text-blue-300 text-xs cursor-pointer"
                            >
                              Unlock
                            </button>
                            {status !== 'suspended' && status !== 'blocked' && (
                              <button
                                type="button"
                                onClick={() => handleStudentAction(id, { status: 'suspended' }, 'suspended')}
                                className="px-2.5 py-1 rounded bg-red-600/20 hover:bg-red-600/30 border border-red-500/30 text-red-300 text-xs cursor-pointer"
                              >
                                Suspend
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* ─── TAB 5: CLASSROOMS ─────────────────────────────────────────── */}
        {activeTab === 'classrooms' && (
          <section data-testid="institute-panel-classrooms" className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-950/60 text-xs uppercase text-slate-400">
                <tr>
                  <th className="px-4 py-3">Classroom</th>
                  <th className="px-4 py-3">Join Code</th>
                  <th className="px-4 py-3">Teacher</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {classrooms.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      No classrooms linked to this institute yet.
                    </td>
                  </tr>
                ) : (
                  classrooms.map((cls) => {
                    const id = cls._id || cls.id;
                    const teacherId = cls.teacher?._id || cls.teacherId || cls.teacher || '';
                    const isArchived = Boolean(cls.archived || cls.status === 'archived');
                    return (
                      <tr key={id} className="hover:bg-slate-800/40">
                        <td className="px-4 py-3 font-medium text-white">{cls.name}</td>
                        <td className="px-4 py-3 font-mono text-xs text-blue-300">{cls.joinCode || cls.code || '—'}</td>
                        <td className="px-4 py-3">
                          <select
                            aria-label={`Assign teacher for ${cls.name}`}
                            value={teacherId}
                            onChange={(e) => handleReassignTeacher(id, e.target.value)}
                            className="px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-xs text-slate-200"
                          >
                            <option value="">Unassigned</option>
                            {teachers.map((t) => (
                              <option key={t._id || t.id} value={t._id || t.id}>
                                {t.name} ({t.email})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`px-2 py-0.5 rounded-full text-xs border ${statusBadgeClass(isArchived ? 'archived' : 'active')}`}>
                            {isArchived ? 'archived' : 'active'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleToggleArchiveClassroom(cls)}
                            className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
                          >
                            {isArchived ? 'Restore' : 'Archive'}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </section>
        )}

        {/* ─── TAB 6: SETTINGS & POLICIES ────────────────────────────────── */}
        {activeTab === 'settings' && (
          <section data-testid="institute-panel-settings">
            <form onSubmit={handleSaveSettings} className="bg-slate-900 border border-slate-800 rounded-xl p-6 max-w-2xl space-y-5">
              <h2 className="text-base font-semibold text-white">Institute Profile & School Policies</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="inst-name" className="block text-xs text-slate-400 mb-1">Institute Name</label>
                  <input
                    id="inst-name"
                    type="text"
                    value={settingsForm.name}
                    onChange={(e) => setSettingsForm((s) => ({ ...s, name: e.target.value }))}
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white"
                  />
                </div>
                <div>
                  <label htmlFor="inst-domain" className="block text-xs text-slate-400 mb-1">Allowed Email Domain</label>
                  <input
                    id="inst-domain"
                    type="text"
                    value={settingsForm.domain}
                    onChange={(e) => setSettingsForm((s) => ({ ...s, domain: e.target.value }))}
                    placeholder="school.edu"
                    className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-sm text-white"
                  />
                </div>
              </div>

              <div className="space-y-3 pt-2 border-t border-slate-800">
                <label className="flex items-center justify-between gap-4 cursor-pointer">
                  <div>
                    <div className="text-sm font-medium text-white">Require Campus LAN</div>
                    <div className="text-xs text-slate-400">Restrict classroom traffic to the configured school LAN server.</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settingsForm.policies.requireCampusLan}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        policies: { ...s.policies, requireCampusLan: e.target.checked },
                      }))
                    }
                    className="w-4 h-4 accent-blue-500"
                  />
                </label>

                <label className="flex items-center justify-between gap-4 cursor-pointer">
                  <div>
                    <div className="text-sm font-medium text-white">Allow Public Project Sharing</div>
                    <div className="text-xs text-slate-400">Let students share simulator links outside the institute.</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settingsForm.policies.allowPublicSharing}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        policies: { ...s.policies, allowPublicSharing: e.target.checked },
                      }))
                    }
                    className="w-4 h-4 accent-blue-500"
                  />
                </label>

                <label className="flex items-center justify-between gap-4 cursor-pointer">
                  <div>
                    <div className="text-sm font-medium text-white">Require Email OTP for IT Admins</div>
                    <div className="text-xs text-slate-400">Enforce 6-digit email verification code on every /institute/login sign-in.</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settingsForm.policies.requireEmailOtp}
                    onChange={(e) =>
                      setSettingsForm((s) => ({
                        ...s,
                        policies: { ...s.policies, requireEmailOtp: e.target.checked },
                      }))
                    }
                    className="w-4 h-4 accent-blue-500"
                  />
                </label>
              </div>

              <button
                type="submit"
                data-testid="save-settings-btn"
                className="px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold cursor-pointer"
              >
                Save Settings & Policies
              </button>
            </form>
          </section>
        )}
      </main>
    </div>
  );
}
