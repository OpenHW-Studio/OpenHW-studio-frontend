import React, { useState, useEffect, useCallback } from 'react';
import { Building2, Plus, UserPlus, Wifi, WifiOff, RefreshCw } from 'lucide-react';
import AdminCard from './AdminCard.jsx';
import OrgGraphExplorer from '../../../components/institute/OrgGraphExplorer.jsx';
import '../../institute/InstitutePortal.css';
import {
  getAdminInstitutes,
  createAdminInstitute,
  createAdminInstituteManager,
  createAdminInstituteTeacher,
  createAdminInstituteStudent,
  getAdminInstituteGraph,
  patchAdminInstituteNode,
} from '../../../services/instituteService.js';

export default function InstitutesTab({ showToast }) {
  const [institutes, setInstitutes] = useState([]);
  const [selectedInstituteId, setSelectedInstituteId] = useState('');
  const [graph, setGraph] = useState({ nodes: [], edges: [], summary: {} });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [instForm, setInstForm] = useState({
    name: '',
    code: '',
    domain: '',
    adminName: '',
    adminEmail: '',
    adminPassword: '',
  });

  const [memberForm, setMemberForm] = useState({
    instituteId: '',
    role: 'manager',
    name: '',
    email: '',
    password: '',
  });

  const notify = (msg, type = 'success') => {
    if (typeof showToast === 'function') showToast(msg, type);
  };

  const loadAll = useCallback(async (filterInstId = selectedInstituteId) => {
    setLoading(true);
    setError('');
    try {
      const [instRes, graphRes] = await Promise.all([
        getAdminInstitutes(),
        getAdminInstituteGraph(filterInstId),
      ]);
      const list = instRes.institutes || [];
      setInstitutes(list);
      setGraph(graphRes || { nodes: [], edges: [], summary: {} });
      if (!memberForm.instituteId && list.length > 0) {
        setMemberForm((prev) => ({ ...prev, instituteId: list[0]._id }));
      }
    } catch (err) {
      setError(err.message || 'Failed to load institutes.');
    } finally {
      setLoading(false);
    }
  }, [selectedInstituteId, memberForm.instituteId]);

  useEffect(() => {
    loadAll(selectedInstituteId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedInstituteId]);

  const handleCreateInstitute = async (e) => {
    e.preventDefault();
    setError('');
    if (!instForm.name.trim() || !instForm.code.trim()) {
      setError('Institute name and code are required.');
      return;
    }
    try {
      await createAdminInstitute({
        name: instForm.name.trim(),
        code: instForm.code.trim().toUpperCase(),
        ...(instForm.domain.trim() ? { domain: instForm.domain.trim() } : {}),
        ...(instForm.adminEmail.trim()
          ? {
              adminName: instForm.adminName.trim() || 'Institute Manager',
              adminEmail: instForm.adminEmail.trim(),
              ...(instForm.adminPassword ? { adminPassword: instForm.adminPassword } : {}),
            }
          : {}),
      });
      setInstForm({ name: '', code: '', domain: '', adminName: '', adminEmail: '', adminPassword: '' });
      notify('Institute created successfully.');
      await loadAll(selectedInstituteId);
    } catch (err) {
      setError(err.message);
      notify(err.message, 'error');
    }
  };

  const handleAddMember = async (role, instituteId, payload) => {
    if (!instituteId) throw new Error('Please select an institute.');
    if (role === 'manager') await createAdminInstituteManager(instituteId, payload);
    else if (role === 'teacher') await createAdminInstituteTeacher(instituteId, payload);
    else await createAdminInstituteStudent(instituteId, payload);
    notify(`${role} added to institute.`);
    await loadAll(selectedInstituteId);
  };

  const handleAddMemberSubmit = async (e) => {
    e.preventDefault();
    setError('');
    try {
      await handleAddMember(memberForm.role, memberForm.instituteId, {
        name: memberForm.name.trim(),
        email: memberForm.email.trim(),
        ...(memberForm.password ? { password: memberForm.password } : {}),
      });
      setMemberForm((prev) => ({ ...prev, name: '', email: '', password: '' }));
    } catch (err) {
      setError(err.message);
      notify(err.message, 'error');
    }
  };

  const handleNodeAction = async (node, payload) => {
    await patchAdminInstituteNode(node.type, node.entityId, payload);
    notify(`Updated ${node.type}: ${node.label}`);
    await loadAll(selectedInstituteId);
  };

  return (
    <div data-testid="admin-institutes-tab" className="inst-tab-stack">
      {error && (
        <div role="alert" className="inst-alert inst-alert--err">
          {error}
        </div>
      )}

      {/* Top Forms */}
      <div className="inst-two-col">
        <AdminCard className="inst-card">
          <form onSubmit={handleCreateInstitute}>
            <div className="inst-card-title">
              <Plus size={16} style={{ color: '#3b82f6' }} />
              Create Institute &amp; Manager
            </div>
            <div className="inst-form-grid-3">
              <input
                type="text"
                value={instForm.name}
                onChange={(e) => setInstForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="Institute name"
                data-testid="create-inst-name"
                className="inst-input"
                required
              />
              <input
                type="text"
                value={instForm.code}
                onChange={(e) => setInstForm((p) => ({ ...p, code: e.target.value }))}
                placeholder="CODE (e.g. NORTH1)"
                data-testid="create-inst-code"
                className="inst-input"
                style={{ textTransform: 'uppercase' }}
                required
              />
              <input
                type="text"
                value={instForm.domain}
                onChange={(e) => setInstForm((p) => ({ ...p, domain: e.target.value }))}
                placeholder="Domain (school.edu)"
                className="inst-input"
              />
            </div>
            <div className="inst-form-grid-3">
              <input
                type="text"
                value={instForm.adminName}
                onChange={(e) => setInstForm((p) => ({ ...p, adminName: e.target.value }))}
                placeholder="Manager name"
                className="inst-input"
              />
              <input
                type="email"
                value={instForm.adminEmail}
                onChange={(e) => setInstForm((p) => ({ ...p, adminEmail: e.target.value }))}
                placeholder="Manager email"
                data-testid="create-inst-admin-email"
                className="inst-input"
              />
              <input
                type="password"
                value={instForm.adminPassword}
                onChange={(e) => setInstForm((p) => ({ ...p, adminPassword: e.target.value }))}
                placeholder="Manager password"
                className="inst-input"
              />
            </div>
            <button type="submit" data-testid="create-inst-submit" className="inst-btn inst-btn--primary">
              Create Institute
            </button>
          </form>
        </AdminCard>

        <AdminCard className="inst-card">
          <form onSubmit={handleAddMemberSubmit}>
            <div className="inst-card-title">
              <UserPlus size={16} style={{ color: '#10b981' }} />
              Add Manager / Teacher / Student
            </div>
            <div className="inst-form-grid-2">
              <select
                value={memberForm.instituteId}
                onChange={(e) => setMemberForm((p) => ({ ...p, instituteId: e.target.value }))}
                aria-label="Target institute"
                className="inst-select"
                required
              >
                <option value="">Select institute</option>
                {institutes.map((inst) => (
                  <option key={inst._id} value={inst._id}>
                    {inst.name} ({inst.code})
                  </option>
                ))}
              </select>
              <select
                value={memberForm.role}
                onChange={(e) => setMemberForm((p) => ({ ...p, role: e.target.value }))}
                aria-label="Member role"
                className="inst-select"
              >
                <option value="manager">Manager (institute_admin)</option>
                <option value="teacher">Teacher</option>
                <option value="student">Student</option>
              </select>
            </div>
            <div className="inst-form-grid-3">
              <input
                type="text"
                value={memberForm.name}
                onChange={(e) => setMemberForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="Full name"
                className="inst-input"
                required
              />
              <input
                type="email"
                value={memberForm.email}
                onChange={(e) => setMemberForm((p) => ({ ...p, email: e.target.value }))}
                placeholder="email@school.edu"
                className="inst-input"
                required
              />
              <input
                type="password"
                value={memberForm.password}
                onChange={(e) => setMemberForm((p) => ({ ...p, password: e.target.value }))}
                placeholder="Temp password"
                className="inst-input"
              />
            </div>
            <button type="submit" data-testid="add-member-submit" className="inst-btn inst-btn--success">
              Add Member
            </button>
          </form>
        </AdminCard>
      </div>

      {/* Institutes Summary */}
      <AdminCard className="inst-card">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: 14,
          }}
        >
          <div className="inst-card-title" style={{ margin: 0 }}>
            <Building2 size={16} style={{ color: '#3b82f6' }} />
            Institutes ({institutes.length})
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <select
              value={selectedInstituteId}
              onChange={(e) => setSelectedInstituteId(e.target.value)}
              aria-label="Filter graph by institute"
              className="inst-select"
              style={{ width: 'auto', minWidth: 200, height: 36 }}
            >
              <option value="">All institutes in graph</option>
              {institutes.map((inst) => (
                <option key={inst._id} value={inst._id}>
                  {inst.name} ({inst.code})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => loadAll(selectedInstituteId)}
              className="inst-btn inst-btn--secondary"
              style={{ width: 36, height: 36, padding: 0 }}
              aria-label="Refresh institutes"
            >
              <RefreshCw size={14} className={loading ? 'ad-spin' : ''} />
            </button>
          </div>
        </div>

        <div className="inst-summary-grid">
          {institutes.length === 0 ? (
            <div className="inst-muted" style={{ gridColumn: '1 / -1', textAlign: 'center', padding: '18px 0' }}>
              No institutes created yet. Use the form above to add the first school or institute.
            </div>
          ) : (
            institutes.map((inst) => (
              <button
                key={inst._id}
                type="button"
                onClick={() => setSelectedInstituteId((prev) => (prev === inst._id ? '' : inst._id))}
                className={`inst-summary-card ${selectedInstituteId === inst._id ? 'is-active' : ''}`}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                  <span style={{ fontSize: 14, fontWeight: 700 }}>{inst.name}</span>
                  <span className={`inst-badge ${inst.campusOnline ? 'inst-badge--ok' : 'inst-badge--neutral'}`}>
                    {inst.campusOnline ? <Wifi size={11} /> : <WifiOff size={11} />}
                    {inst.campusOnline ? 'Online' : 'Offline'}
                  </span>
                </div>
                <div style={{ fontSize: 11, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: '#60a5fa', marginBottom: 8 }}>
                  {inst.code}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 12, color: 'var(--ad-text-2, #94a3b8)' }}>
                  <span>{inst.counts?.managers ?? 0} mgrs</span>
                  <span>•</span>
                  <span>{inst.counts?.teachers ?? 0} teachers</span>
                  <span>•</span>
                  <span>{inst.counts?.classrooms ?? 0} classes</span>
                  <span>•</span>
                  <span>{inst.counts?.students ?? 0} students</span>
                </div>
              </button>
            ))
          )}
        </div>
      </AdminCard>

      {/* Interactive Cross-Institute Relationship Graph */}
      <OrgGraphExplorer
        graph={graph}
        loading={loading}
        mode="admin"
        onRefresh={() => loadAll(selectedInstituteId)}
        onNodeAction={handleNodeAction}
        onCreateMember={handleAddMember}
      />
    </div>
  );
}
