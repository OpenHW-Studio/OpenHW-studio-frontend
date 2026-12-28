import { useState, useEffect, useCallback, useMemo } from 'react';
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
import './InstitutePortal.css';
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

const PAGE_SIZE = 25;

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

const statusBadgeModifier = (status) => {
  const s = String(status || 'active').toLowerCase();
  if (s === 'active' || s === 'approved') return 'inst-badge--ok';
  if (s === 'pending') return 'inst-badge--pending';
  if (s === 'suspended' || s === 'blocked' || s === 'archived') return 'inst-badge--bad';
  return 'inst-badge--neutral';
};

export default function InstituteDashboardPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState('overview');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  const [overview, setOverview] = useState(null);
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

  const [teachers, setTeachers] = useState([]);
  const [teachersPage, setTeachersPage] = useState(1);
  const [newTeacher, setNewTeacher] = useState({ name: '', email: '', password: '' });

  const [students, setStudents] = useState([]);
  const [studentsPage, setStudentsPage] = useState(1);
  const [studentSearch, setStudentSearch] = useState('');
  const [studentStatusFilter, setStudentStatusFilter] = useState('all');
  const [isBrowserOnline, setIsBrowserOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );

  useEffect(() => {
    const onOnline = () => setIsBrowserOnline(true);
    const onOffline = () => setIsBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);
  const [csvText, setCsvText] = useState('');
  const [importSummary, setImportSummary] = useState('');

  const csvPreview = useMemo(() => {
    const rawLines = String(csvText || '').split(/\r?\n/);
    const nonEmpty = rawLines
      .map((raw, idx) => ({ lineNumber: idx + 1, raw: raw.trim() }))
      .filter((entry) => entry.raw.length > 0);
    if (nonEmpty.length === 0) {
      return { validRows: [], invalidRows: [] };
    }

    const firstCells = nonEmpty[0].raw.split(',').map((c) => c.trim().toLowerCase());
    const hasHeader = firstCells.includes('email') || firstCells.includes('name');
    const dataEntries = hasHeader ? nonEmpty.slice(1) : nonEmpty;
    const nameIdx = hasHeader && firstCells.indexOf('name') !== -1 ? firstCells.indexOf('name') : 0;
    const emailIdx = hasHeader && firstCells.indexOf('email') !== -1 ? firstCells.indexOf('email') : 1;
    const gradeIdx = hasHeader ? firstCells.indexOf('grade') : -1;

    const validRows = [];
    const invalidRows = [];
    for (const entry of dataEntries) {
      const cols = entry.raw.split(',').map((c) => c.trim());
      const name = cols[nameIdx] || '';
      const email = (cols[emailIdx] || '').toLowerCase();
      const grade = gradeIdx >= 0 ? cols[gradeIdx] || '' : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        invalidRows.push({
          lineNumber: entry.lineNumber,
          raw: entry.raw,
          reason: email ? `Invalid email "${email}"` : 'Missing email',
        });
      } else {
        validRows.push({ lineNumber: entry.lineNumber, name, email, grade });
      }
    }
    return { validRows, invalidRows };
  }, [csvText]);

  const [classrooms, setClassrooms] = useState([]);
  const [orgGraph, setOrgGraph] = useState({ nodes: [], edges: [], summary: {} });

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
    if (teacherRes.teachers?.length) setTeachers(teacherRes.teachers);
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
    if (node.type === 'institute') await updateInstituteCampus(payload);
    else if (node.type === 'teacher') await updateInstituteTeacher(node.entityId, payload);
    else if (node.type === 'student') await updateInstituteStudent(node.entityId, payload);
    else if (node.type === 'classroom') await updateInstituteClassroom(node.entityId, payload);
    await loadGraph();
  };

  const handleGraphCreateMember = async (memberRole, _instId, payload) => {
    if (memberRole === 'teacher') await createInstituteTeacher(payload);
    else await bulkImportInstituteStudents([payload]);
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
    <div className="inst-page">
      <header className="inst-header">
        <div className="inst-header-inner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: 12,
                background: 'rgba(59,130,246,0.14)',
                border: '1px solid rgba(59,130,246,0.3)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#60a5fa',
              }}
            >
              <Building2 size={20} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h1 style={{ fontSize: 18, fontWeight: 700, color: '#f8fafc', margin: 0 }}>
                  {instSummary.name || 'Institute Admin Console'}
                </h1>
                {instSummary.code && (
                  <span
                    style={{
                      fontSize: 11,
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      padding: '2px 8px',
                      borderRadius: 6,
                      background: '#141e33',
                      border: '1px solid #2a3d5a',
                      color: '#60a5fa',
                    }}
                  >
                    {instSummary.code}
                  </span>
                )}
              </div>
              <p className="inst-muted" style={{ margin: '2px 0 0' }}>
                School IT Manager Portal • {user?.email || 'institute_admin'}
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              data-testid="institute-mode-pill"
              role="status"
              aria-live="polite"
              className={`inst-badge ${
                !isBrowserOnline
                  ? 'inst-badge--bad'
                  : campusOnline
                    ? 'inst-badge--ok'
                    : 'inst-badge--neutral'
              }`}
              title="Current connection mode"
            >
              {!isBrowserOnline ? (
                <>
                  <WifiOff size={12} aria-hidden="true" />
                  Offline
                </>
              ) : campusOnline ? (
                <>
                  <Wifi size={12} aria-hidden="true" />
                  School LAN
                </>
              ) : (
                <>
                  <Server size={12} aria-hidden="true" />
                  OpenHW Cloud
                </>
              )}
            </span>
            <button
              type="button"
              onClick={() => refreshActiveTab(activeTab)}
              disabled={loading}
              className="inst-btn inst-btn--secondary"
            >
              <RefreshCw size={14} className={loading ? 'ad-spin' : ''} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleLogout}
              data-testid="institute-logout-btn"
              className="inst-btn inst-btn--danger"
            >
              <LogOut size={14} />
              Sign Out
            </button>
          </div>
        </div>

        <nav className="inst-tabs" aria-label="Institute Dashboard Tabs">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activeTab === id}
              data-testid={`institute-tab-${id}`}
              onClick={() => setActiveTab(id)}
              className={`inst-tab-btn ${activeTab === id ? 'is-active' : ''}`}
            >
              <Icon size={15} />
              {label}
            </button>
          ))}
        </nav>
      </header>

      <main className="inst-main">
        {error && (
          <div role="alert" data-testid="institute-dashboard-error" className="inst-alert inst-alert--err">
            <ShieldAlert size={16} style={{ flexShrink: 0 }} />
            <span>{error}</span>
          </div>
        )}

        {toast && (
          <div data-testid="institute-dashboard-toast" className="inst-alert inst-alert--ok">
            {toast}
          </div>
        )}

        {/* TAB 1: OVERVIEW */}
        {activeTab === 'overview' && (
          <section data-testid="institute-panel-overview" className="inst-tab-stack">
            <div className="inst-stat-grid">
              <div className="inst-card">
                <div className="inst-label" style={{ marginBottom: 0 }}>Teachers</div>
                <div className="inst-stat-value">{teacherCount}</div>
                <div className="inst-muted">Seat limit: {seatLimit.teachers || 'Unlimited'}</div>
              </div>
              <div className="inst-card">
                <div className="inst-label" style={{ marginBottom: 0 }}>Students</div>
                <div className="inst-stat-value">{studentCount}</div>
                <div className="inst-muted">Seat limit: {seatLimit.students || 'Unlimited'}</div>
              </div>
              <div className="inst-card">
                <div className="inst-label" style={{ marginBottom: 0 }}>Classrooms</div>
                <div className="inst-stat-value">{classroomCount}</div>
                <div className="inst-muted">Managed under institute</div>
              </div>
              <div className="inst-card">
                <div className="inst-label" style={{ marginBottom: 8 }}>Campus Box</div>
                <div>
                  <span
                    data-testid="campus-status-badge"
                    className={`inst-badge ${campusOnline ? 'inst-badge--ok' : 'inst-badge--neutral'}`}
                  >
                    {campusOnline ? <Wifi size={12} /> : <WifiOff size={12} />}
                    {campusOnline ? 'Online' : 'Offline'}
                  </span>
                </div>
                <div className="inst-muted" style={{ marginTop: 10 }}>
                  {instSummary.campusLastSeenAt
                    ? `Last seen: ${new Date(instSummary.campusLastSeenAt).toLocaleString()}`
                    : 'No heartbeat received yet'}
                </div>
              </div>
            </div>

            <div className="inst-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <h2 className="inst-card-title" style={{ margin: 0 }}>Seat Usage</h2>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#94a3b8', marginBottom: 6 }}>
                  <span>Teacher Seats</span>
                  <span>{teacherCount} / {seatLimit.teachers || '∞'}</span>
                </div>
                <div className="inst-progress-track">
                  <div className="inst-progress-fill" style={{ width: `${teacherPct}%`, background: '#3b82f6' }} />
                </div>
              </div>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#94a3b8', marginBottom: 6 }}>
                  <span>Student Seats</span>
                  <span>{studentCount} / {seatLimit.students || '∞'}</span>
                </div>
                <div className="inst-progress-track">
                  <div className="inst-progress-fill" style={{ width: `${studentPct}%`, background: '#10b981' }} />
                </div>
              </div>
            </div>
          </section>
        )}

        {/* TAB 2: ORG GRAPH */}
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

        {/* TAB 3: CAMPUS BOX & LAN SERVER */}
        {activeTab === 'campus' && (
          <section data-testid="institute-panel-campus" className="inst-two-col">
            <form onSubmit={handleSaveLanUrl} className="inst-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <h2 className="inst-card-title" style={{ margin: 0 }}>Campus LAN Server URL</h2>
              <p className="inst-muted" style={{ margin: 0 }}>
                All classrooms belonging to this institute inherit this LAN server URL unless overridden individually.
              </p>
              <input
                type="url"
                value={lanUrlInput}
                onChange={(e) => setLanUrlInput(e.target.value)}
                placeholder="http://openhw-campus.local:5000"
                data-testid="campus-lan-url-input"
                className="inst-input"
              />
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                <button type="submit" data-testid="campus-save-url-btn" className="inst-btn inst-btn--primary">
                  Save LAN Server URL
                </button>
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testingConn}
                  data-testid="campus-test-conn-btn"
                  className="inst-btn inst-btn--secondary"
                >
                  {testingConn ? 'Testing...' : 'Test Connection'}
                </button>
              </div>
              {testResult && (
                <div
                  data-testid="campus-test-result"
                  className={`inst-alert ${testResult.ok ? 'inst-alert--ok' : 'inst-alert--err'}`}
                >
                  {testResult.message}
                </div>
              )}
            </form>

            <div className="inst-card" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <span className="inst-label" style={{ marginBottom: 0 }}>6-Digit Campus Join Code</span>
                  <button
                    type="button"
                    onClick={handleRotateJoinCode}
                    data-testid="campus-rotate-code-btn"
                    className="inst-btn inst-btn--secondary inst-btn--sm"
                    style={{ color: '#60a5fa' }}
                  >
                    Rotate Code
                  </button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div data-testid="campus-join-code" className="inst-code-box">
                    {campus.campusJoinCode || '------'}
                  </div>
                  <button
                    type="button"
                    onClick={() => copyValue('code', campus.campusJoinCode)}
                    className="inst-btn inst-btn--secondary"
                    style={{ width: 42, height: 42, padding: 0 }}
                    aria-label="Copy join code"
                  >
                    {copiedField === 'code' ? <Check size={16} color="#34d399" /> : <Copy size={16} />}
                  </button>
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <span className="inst-label" style={{ marginBottom: 0 }}>Campus Sync Token</span>
                  <button
                    type="button"
                    onClick={handleRotateSyncToken}
                    data-testid="campus-rotate-token-btn"
                    className="inst-btn inst-btn--secondary inst-btn--sm"
                    style={{ color: '#60a5fa' }}
                  >
                    Rotate Token
                  </button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div
                    data-testid="campus-sync-token"
                    className="inst-code-box"
                    style={{ fontSize: 12.5, letterSpacing: 'normal', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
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
                    className="inst-btn inst-btn--secondary"
                    style={{ width: 42, height: 42, padding: 0 }}
                    aria-label="Toggle sync token visibility"
                  >
                    {showSyncToken ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => copyValue('token', campus.campusSyncToken)}
                    className="inst-btn inst-btn--secondary"
                    style={{ width: 42, height: 42, padding: 0 }}
                    aria-label="Copy sync token"
                  >
                    {copiedField === 'token' ? <Check size={16} color="#34d399" /> : <Copy size={16} />}
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* TAB 4: TEACHERS */}
        {activeTab === 'teachers' && (
          <section data-testid="institute-panel-teachers" className="inst-tab-stack">
            <form onSubmit={handleAddTeacher} className="inst-card">
              <div className="inst-form-grid-3" style={{ marginBottom: 12 }}>
                <div>
                  <label className="inst-label">Teacher Name</label>
                  <input
                    type="text"
                    value={newTeacher.name}
                    onChange={(e) => setNewTeacher((t) => ({ ...t, name: e.target.value }))}
                    placeholder="Dr. Ada Lovelace"
                    className="inst-input"
                    required
                  />
                </div>
                <div>
                  <label className="inst-label">Email</label>
                  <input
                    type="email"
                    value={newTeacher.email}
                    onChange={(e) => setNewTeacher((t) => ({ ...t, email: e.target.value }))}
                    placeholder="ada@school.edu"
                    className="inst-input"
                    required
                  />
                </div>
                <div>
                  <label className="inst-label">Temp Password (optional)</label>
                  <input
                    type="password"
                    value={newTeacher.password}
                    onChange={(e) => setNewTeacher((t) => ({ ...t, password: e.target.value }))}
                    placeholder="Auto-generated if blank"
                    className="inst-input"
                  />
                </div>
              </div>
              <button type="submit" data-testid="add-teacher-btn" className="inst-btn inst-btn--primary">
                Invite / Add Teacher
              </button>
            </form>

            <div className="inst-table-wrap">
              <table className="inst-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Email</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {teachers.length === 0 ? (
                    <tr>
                      <td colSpan={4} style={{ textAlign: 'center', color: '#64748b', padding: 28 }}>
                        No teachers found in this institute.
                      </td>
                    </tr>
                  ) : (
                    teachers
                      .slice(
                        (Math.min(teachersPage, Math.max(1, Math.ceil(teachers.length / PAGE_SIZE))) - 1) * PAGE_SIZE,
                        Math.min(teachersPage, Math.max(1, Math.ceil(teachers.length / PAGE_SIZE))) * PAGE_SIZE,
                      )
                      .map((t) => {
                      const id = t._id || t.id;
                      const status = t.status || (t.isBlocked ? 'suspended' : 'active');
                      return (
                        <tr key={id}>
                          <td style={{ fontWeight: 600 }}>{t.name}</td>
                          <td style={{ color: '#94a3b8' }}>{t.email}</td>
                          <td>
                            <span className={`inst-badge ${statusBadgeModifier(status)}`}>{status}</span>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div style={{ display: 'inline-flex', gap: 6 }}>
                              {status === 'pending' && (
                                <button
                                  type="button"
                                  onClick={() => handleTeacherAction(id, { status: 'active', action: 'approve' }, 'approved')}
                                  className="inst-btn inst-btn--success inst-btn--sm"
                                >
                                  Approve
                                </button>
                              )}
                              {status !== 'suspended' && status !== 'blocked' ? (
                                <button
                                  type="button"
                                  onClick={() => handleTeacherAction(id, { status: 'suspended', isBlocked: true, action: 'suspend' }, 'suspended')}
                                  className="inst-btn inst-btn--danger inst-btn--sm"
                                >
                                  Suspend
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleTeacherAction(id, { status: 'active', isBlocked: false, action: 'reactivate' }, 'reactivated')}
                                  className="inst-btn inst-btn--primary inst-btn--sm"
                                >
                                  Reactivate
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
              {teachers.length > PAGE_SIZE && (() => {
                const totalPages = Math.max(1, Math.ceil(teachers.length / PAGE_SIZE));
                const page = Math.min(teachersPage, totalPages);
                const start = (page - 1) * PAGE_SIZE + 1;
                const end = Math.min(page * PAGE_SIZE, teachers.length);
                return (
                  <div
                    data-testid="teachers-pagination"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '10px 14px',
                      borderTop: '1px solid #1e2d47',
                      fontSize: 12,
                      color: '#94a3b8',
                    }}
                  >
                    <span>Showing {start}–{end} of {teachers.length}</span>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <button
                        type="button"
                        disabled={page <= 1}
                        onClick={() => setTeachersPage((p) => Math.max(1, p - 1))}
                        className="inst-btn inst-btn--secondary inst-btn--sm"
                      >
                        Prev
                      </button>
                      <span>Page {page} / {totalPages}</span>
                      <button
                        type="button"
                        disabled={page >= totalPages}
                        onClick={() => setTeachersPage((p) => Math.min(totalPages, p + 1))}
                        className="inst-btn inst-btn--secondary inst-btn--sm"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          </section>
        )}

        {/* TAB 5: STUDENTS */}
        {activeTab === 'students' && (
          <section data-testid="institute-panel-students" className="inst-tab-stack">
            <form onSubmit={handleBulkImport} className="inst-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <h2 className="inst-card-title" style={{ margin: 0 }}>Bulk CSV Import</h2>
                <label className="inst-btn inst-btn--secondary inst-btn--sm">
                  <Upload size={13} />
                  Upload CSV
                  <input type="file" accept=".csv,text/csv" onChange={handleCsvFileUpload} style={{ display: 'none' }} />
                </label>
              </div>
              <textarea
                rows={3}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder={'name,email,password,grade\nGrace Hopper,grace@school.edu,TempPass123,10'}
                aria-label="Bulk student CSV input"
                data-testid="student-csv-input"
                className="inst-textarea"
              />
              {(csvPreview.validRows.length > 0 || csvPreview.invalidRows.length > 0) && (
                <div
                  data-testid="student-csv-preview"
                  style={{
                    border: '1px solid #334155',
                    borderRadius: 8,
                    padding: '10px 12px',
                    background: 'rgba(15, 23, 42, 0.45)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    fontSize: 12.5,
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
                    <span style={{ color: '#34d399', fontWeight: 600 }}>
                      {csvPreview.validRows.length} valid row(s) ready
                    </span>
                    {csvPreview.invalidRows.length > 0 && (
                      <span data-testid="student-csv-invalid-summary" style={{ color: '#fbbf24', fontWeight: 600 }}>
                        {csvPreview.invalidRows.length} invalid row(s) will be skipped
                      </span>
                    )}
                  </div>
                  {csvPreview.validRows.length > 0 && (
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                        <thead>
                          <tr style={{ color: '#94a3b8', textAlign: 'left', borderBottom: '1px solid #1e293b' }}>
                            <th style={{ padding: '4px 8px' }}>Line</th>
                            <th style={{ padding: '4px 8px' }}>Name</th>
                            <th style={{ padding: '4px 8px' }}>Email</th>
                            {csvPreview.validRows.some((r) => r.grade) && (
                              <th style={{ padding: '4px 8px' }}>Grade</th>
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {csvPreview.validRows.slice(0, 5).map((row) => (
                            <tr key={row.lineNumber} style={{ borderBottom: '1px solid rgba(30, 41, 59, 0.6)' }}>
                              <td style={{ padding: '4px 8px', color: '#64748b' }}>{row.lineNumber}</td>
                              <td style={{ padding: '4px 8px', color: '#e2e8f0' }}>{row.name || '—'}</td>
                              <td style={{ padding: '4px 8px', color: '#cbd5e1' }}>{row.email}</td>
                              {csvPreview.validRows.some((r) => r.grade) && (
                                <td style={{ padding: '4px 8px', color: '#94a3b8' }}>{row.grade || '—'}</td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {csvPreview.validRows.length > 5 && (
                        <div style={{ color: '#94a3b8', fontSize: 11.5, marginTop: 4 }}>
                          …and {csvPreview.validRows.length - 5} more valid row(s).
                        </div>
                      )}
                    </div>
                  )}
                  {csvPreview.invalidRows.length > 0 && (
                    <ul style={{ margin: 0, paddingLeft: 18, color: '#fcd34d', fontSize: 11.5 }}>
                      {csvPreview.invalidRows.slice(0, 5).map((bad) => (
                        <li key={bad.lineNumber}>
                          Line {bad.lineNumber}: {bad.reason}
                        </li>
                      ))}
                      {csvPreview.invalidRows.length > 5 && (
                        <li>…and {csvPreview.invalidRows.length - 5} more invalid row(s).</li>
                      )}
                    </ul>
                  )}
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <button type="submit" data-testid="student-import-btn" className="inst-btn inst-btn--primary">
                  Import Students
                </button>
                {importSummary && <span style={{ fontSize: 12.5, color: '#34d399' }}>{importSummary}</span>}
              </div>
            </form>

            <form onSubmit={handleStudentFilterSubmit} style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              <div className="inst-input-icon-wrap" style={{ flex: '1 1 240px' }}>
                <Search className="inst-input-icon" />
                <input
                  type="text"
                  value={studentSearch}
                  onChange={(e) => setStudentSearch(e.target.value)}
                  placeholder="Search students by name or email..."
                  data-testid="student-search-input"
                  className="inst-input inst-input--with-icon"
                />
              </div>
              <select
                value={studentStatusFilter}
                onChange={(e) => setStudentStatusFilter(e.target.value)}
                className="inst-select"
                style={{ width: 'auto', minWidth: 160 }}
              >
                <option value="all">All statuses</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
              <button type="submit" className="inst-btn inst-btn--secondary">Filter</button>
            </form>

            <div className="inst-table-wrap">
              <table className="inst-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Email</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {students.length === 0 ? (
                    <tr>
                      <td colSpan={4} style={{ textAlign: 'center', color: '#64748b', padding: 28 }}>
                        No students found.
                      </td>
                    </tr>
                  ) : (
                    students
                      .slice(
                        (Math.min(studentsPage, Math.max(1, Math.ceil(students.length / PAGE_SIZE))) - 1) * PAGE_SIZE,
                        Math.min(studentsPage, Math.max(1, Math.ceil(students.length / PAGE_SIZE))) * PAGE_SIZE,
                      )
                      .map((s) => {
                      const id = s._id || s.id;
                      const status = s.status || (s.isBlocked ? 'suspended' : 'active');
                      return (
                        <tr key={id}>
                          <td style={{ fontWeight: 600 }}>{s.name}</td>
                          <td style={{ color: '#94a3b8' }}>{s.email}</td>
                          <td>
                            <span className={`inst-badge ${statusBadgeModifier(status)}`}>{status}</span>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                              <button
                                type="button"
                                onClick={() => {
                                  const tempPassword = `OHW-${Math.random().toString(36).slice(2, 10)}`;
                                  handleStudentAction(id, { newPassword: tempPassword }, `password reset (temp: ${tempPassword})`);
                                }}
                                className="inst-btn inst-btn--secondary inst-btn--sm"
                              >
                                Reset Password
                              </button>
                              <button
                                type="button"
                                onClick={() => handleStudentAction(id, { unlock: true, status: 'active' }, 'unlocked')}
                                className="inst-btn inst-btn--primary inst-btn--sm"
                              >
                                Unlock
                              </button>
                              {status !== 'suspended' && status !== 'blocked' && (
                                <button
                                  type="button"
                                  onClick={() => handleStudentAction(id, { status: 'suspended' }, 'suspended')}
                                  className="inst-btn inst-btn--danger inst-btn--sm"
                                >
                                  Suspend
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
              {students.length > PAGE_SIZE && (() => {
                const totalPages = Math.max(1, Math.ceil(students.length / PAGE_SIZE));
                const page = Math.min(studentsPage, totalPages);
                const start = (page - 1) * PAGE_SIZE + 1;
                const end = Math.min(page * PAGE_SIZE, students.length);
                return (
                  <div
                    data-testid="students-pagination"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '10px 14px',
                      borderTop: '1px solid #1e2d47',
                      fontSize: 12,
                      color: '#94a3b8',
                    }}
                  >
                    <span>Showing {start}–{end} of {students.length}</span>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <button
                        type="button"
                        disabled={page <= 1}
                        onClick={() => setStudentsPage((p) => Math.max(1, p - 1))}
                        className="inst-btn inst-btn--secondary inst-btn--sm"
                      >
                        Prev
                      </button>
                      <span>Page {page} / {totalPages}</span>
                      <button
                        type="button"
                        disabled={page >= totalPages}
                        onClick={() => setStudentsPage((p) => Math.min(totalPages, p + 1))}
                        className="inst-btn inst-btn--secondary inst-btn--sm"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          </section>
        )}

        {/* TAB 6: CLASSROOMS */}
        {activeTab === 'classrooms' && (
          <section data-testid="institute-panel-classrooms" className="inst-table-wrap">
            <table className="inst-table">
              <thead>
                <tr>
                  <th>Classroom</th>
                  <th>Join Code</th>
                  <th>Teacher</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {classrooms.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', color: '#64748b', padding: 28 }}>
                      No classrooms linked to this institute yet.
                    </td>
                  </tr>
                ) : (
                  classrooms.map((cls) => {
                    const id = cls._id || cls.id;
                    const teacherId = cls.teacher?._id || cls.teacherId || cls.teacher || '';
                    const isArchived = Boolean(cls.archived || cls.status === 'archived');
                    return (
                      <tr key={id}>
                        <td style={{ fontWeight: 600 }}>{cls.name}</td>
                        <td style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: '#60a5fa' }}>
                          {cls.joinCode || cls.code || '—'}
                        </td>
                        <td>
                          <select
                            aria-label={`Assign teacher for ${cls.name}`}
                            value={teacherId}
                            onChange={(e) => handleReassignTeacher(id, e.target.value)}
                            className="inst-select"
                            style={{ height: 34, minWidth: 180 }}
                          >
                            <option value="">Unassigned</option>
                            {teachers.map((t) => (
                              <option key={t._id || t.id} value={t._id || t.id}>
                                {t.name} ({t.email})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <span className={`inst-badge ${statusBadgeModifier(isArchived ? 'archived' : 'active')}`}>
                            {isArchived ? 'archived' : 'active'}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <button
                            type="button"
                            onClick={() => handleToggleArchiveClassroom(cls)}
                            className="inst-btn inst-btn--secondary inst-btn--sm"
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

        {/* TAB 7: SETTINGS & POLICIES */}
        {activeTab === 'settings' && (
          <section data-testid="institute-panel-settings">
            <form onSubmit={handleSaveSettings} className="inst-card" style={{ maxWidth: 680 }}>
              <h2 className="inst-card-title">Institute Profile &amp; School Policies</h2>
              <div className="inst-form-grid-2" style={{ marginBottom: 16 }}>
                <div>
                  <label htmlFor="inst-name" className="inst-label">Institute Name</label>
                  <input
                    id="inst-name"
                    type="text"
                    value={settingsForm.name}
                    onChange={(e) => setSettingsForm((s) => ({ ...s, name: e.target.value }))}
                    className="inst-input"
                  />
                </div>
                <div>
                  <label htmlFor="inst-domain" className="inst-label">Allowed Email Domain</label>
                  <input
                    id="inst-domain"
                    type="text"
                    value={settingsForm.domain}
                    onChange={(e) => setSettingsForm((s) => ({ ...s, domain: e.target.value }))}
                    placeholder="school.edu"
                    className="inst-input"
                  />
                </div>
              </div>

              <div style={{ marginBottom: 16 }}>
                <label className="inst-policy-row">
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: '#f8fafc' }}>Require Campus LAN</div>
                    <div className="inst-muted">Restrict classroom traffic to the configured school LAN server.</div>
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
                    style={{ width: 18, height: 18, accentColor: '#3b82f6' }}
                  />
                </label>

                <label className="inst-policy-row">
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: '#f8fafc' }}>Allow Public Project Sharing</div>
                    <div className="inst-muted">Let students share simulator links outside the institute.</div>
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
                    style={{ width: 18, height: 18, accentColor: '#3b82f6' }}
                  />
                </label>

                <label className="inst-policy-row">
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600, color: '#f8fafc' }}>Require Email OTP for IT Admins</div>
                    <div className="inst-muted">Enforce 6-digit email verification code on every /institute/login sign-in.</div>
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
                    style={{ width: 18, height: 18, accentColor: '#3b82f6' }}
                  />
                </label>
              </div>

              <button type="submit" data-testid="save-settings-btn" className="inst-btn inst-btn--primary">
                Save Settings &amp; Policies
              </button>
            </form>
          </section>
        )}
      </main>
    </div>
  );
}
