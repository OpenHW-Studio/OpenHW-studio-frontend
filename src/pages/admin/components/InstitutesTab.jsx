import React, { useState, useEffect, useCallback } from 'react';
import { Building2, Plus, UserPlus, Wifi, WifiOff, RefreshCw } from 'lucide-react';
import OrgGraphExplorer from '../../../components/institute/OrgGraphExplorer.jsx';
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

  // Create Institute + Manager form
  const [instForm, setInstForm] = useState({
    name: '',
    code: '',
    domain: '',
    adminName: '',
    adminEmail: '',
    adminPassword: '',
  });

  // Add Member form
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
    <div data-testid="admin-institutes-tab" className="space-y-6">
      {error && (
        <div role="alert" className="px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/30 text-red-300 text-sm">
          {error}
        </div>
      )}

      {/* Top Forms: Create Institute + Add Member */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <form onSubmit={handleCreateInstitute} className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Plus className="w-4 h-4 text-blue-400" />
            Create Institute &amp; Manager
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              type="text"
              value={instForm.name}
              onChange={(e) => setInstForm((p) => ({ ...p, name: e.target.value }))}
              placeholder="Institute name"
              data-testid="create-inst-name"
              className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
              required
            />
            <input
              type="text"
              value={instForm.code}
              onChange={(e) => setInstForm((p) => ({ ...p, code: e.target.value }))}
              placeholder="CODE (e.g. NORTH1)"
              data-testid="create-inst-code"
              className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white uppercase"
              required
            />
            <input
              type="text"
              value={instForm.domain}
              onChange={(e) => setInstForm((p) => ({ ...p, domain: e.target.value }))}
              placeholder="Domain (school.edu)"
              className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              type="text"
              value={instForm.adminName}
              onChange={(e) => setInstForm((p) => ({ ...p, adminName: e.target.value }))}
              placeholder="Manager name"
              className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
            />
            <input
              type="email"
              value={instForm.adminEmail}
              onChange={(e) => setInstForm((p) => ({ ...p, adminEmail: e.target.value }))}
              placeholder="Manager email"
              data-testid="create-inst-admin-email"
              className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
            />
            <input
              type="password"
              value={instForm.adminPassword}
              onChange={(e) => setInstForm((p) => ({ ...p, adminPassword: e.target.value }))}
              placeholder="Manager password"
              className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
            />
          </div>
          <button
            type="submit"
            data-testid="create-inst-submit"
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
          >
            Create Institute
          </button>
        </form>

        <form onSubmit={handleAddMemberSubmit} className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <UserPlus className="w-4 h-4 text-emerald-400" />
            Add Manager / Teacher / Student
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <select
              value={memberForm.instituteId}
              onChange={(e) => setMemberForm((p) => ({ ...p, instituteId: e.target.value }))}
              aria-label="Target institute"
              className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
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
              className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
            >
              <option value="manager">Manager (institute_admin)</option>
              <option value="teacher">Teacher</option>
              <option value="student">Student</option>
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              type="text"
              value={memberForm.name}
              onChange={(e) => setMemberForm((p) => ({ ...p, name: e.target.value }))}
              placeholder="Full name"
              className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
              required
            />
            <input
              type="email"
              value={memberForm.email}
              onChange={(e) => setMemberForm((p) => ({ ...p, email: e.target.value }))}
              placeholder="email@school.edu"
              className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
              required
            />
            <input
              type="password"
              value={memberForm.password}
              onChange={(e) => setMemberForm((p) => ({ ...p, password: e.target.value }))}
              placeholder="Temp password"
              className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
            />
          </div>
          <button
            type="submit"
            data-testid="add-member-submit"
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
          >
            Add Member
          </button>
        </form>
      </div>

      {/* Institutes Summary Cards */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Building2 className="w-4 h-4 text-blue-400" />
            Institutes ({institutes.length})
          </div>
          <div className="flex items-center gap-2">
            <select
              value={selectedInstituteId}
              onChange={(e) => setSelectedInstituteId(e.target.value)}
              aria-label="Filter graph by institute"
              className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200"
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
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
              aria-label="Refresh institutes"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {institutes.length === 0 ? (
            <div className="col-span-full text-xs text-slate-500 py-4 text-center">
              No institutes created yet. Use the form above to add the first school or institute.
            </div>
          ) : (
            institutes.map((inst) => (
              <button
                key={inst._id}
                type="button"
                onClick={() => setSelectedInstituteId((prev) => (prev === inst._id ? '' : inst._id))}
                className={`text-left p-4 rounded-xl border transition-all cursor-pointer ${
                  selectedInstituteId === inst._id
                    ? 'bg-blue-500/10 border-blue-500/50'
                    : 'bg-slate-950/60 border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-sm font-semibold text-white truncate">{inst.name}</span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] border ${
                      inst.campusOnline
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        : 'bg-slate-800 text-slate-400 border-slate-700'
                    }`}
                  >
                    {inst.campusOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                    {inst.campusOnline ? 'Online' : 'Offline'}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-blue-300 mb-2">{inst.code}</div>
                <div className="flex flex-wrap gap-2 text-[11px] text-slate-400">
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
      </div>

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
