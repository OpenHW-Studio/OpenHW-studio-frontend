/**
 * INSTITUTE SERVICE
 * API client for the Institute & School IT Manager (`institute_admin`) portal.
 */

import { getToken, getAdminToken } from './authService.js';

const BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';

const jsonHeaders = () => ({
  'Content-Type': 'application/json',
});

const authHeaders = () => {
  const token = getToken();
  if (!token) {
    throw new Error('No session token found. Please sign in at /institute/login.');
  }
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
};

const adminAuthHeaders = () => {
  const token = getAdminToken();
  if (!token) {
    throw new Error('No admin session token found. Please sign in at /admin/login.');
  }
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
};

const parseResponse = async (response, fallbackMessage) => {
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const err = new Error(data.message || data.error || fallbackMessage);
    err.status = response.status;
    err.data = data;
    throw err;
  }
  return data;
};

// ─── Institute Portal Auth (Strict Separate Login + Email OTP) ─────────────

export const loginInstitute = async ({ email, password }) => {
  const response = await fetch(`${BASE_URL}/institute/auth/login`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ email, password }),
  });
  return parseResponse(response, 'Institute login failed');
};

export const googleLoginInstitute = async (payload) => {
  const response = await fetch(`${BASE_URL}/institute/auth/google`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify(payload),
  });
  return parseResponse(response, 'Institute Google sign-in failed');
};

export const verifyInstituteOtp = async ({ pendingToken, otp }) => {
  const response = await fetch(`${BASE_URL}/institute/auth/verify-otp`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ pendingToken, otp }),
  });
  return parseResponse(response, 'OTP verification failed');
};

// ─── Institute Overview ─────────────────────────────────────────────────────

export const getInstituteOverview = async () => {
  const response = await fetch(`${BASE_URL}/institute/overview`, {
    method: 'GET',
    headers: authHeaders(),
  });
  return parseResponse(response, 'Failed to load institute overview');
};

// ─── Campus Box & LAN Server ────────────────────────────────────────────────

export const getInstituteCampus = async () => {
  const response = await fetch(`${BASE_URL}/institute/campus`, {
    method: 'GET',
    headers: authHeaders(),
  });
  return parseResponse(response, 'Failed to load campus settings');
};

export const updateInstituteCampus = async (payload) => {
  const response = await fetch(`${BASE_URL}/institute/campus`, {
    method: 'PATCH',
    headers: authHeaders(),
    body: JSON.stringify(payload),
  });
  return parseResponse(response, 'Failed to update campus settings');
};

export const testCampusConnection = async (lanServerUrl, fetchImpl = fetch) => {
  const base = String(lanServerUrl || '').trim().replace(/\/+$/, '');
  if (!base) {
    throw new Error('Please enter a LAN Server URL first.');
  }
  const url = `${base}/api/health`;
  const startedAt = Date.now();
  const response = await fetchImpl(url, { method: 'GET' });
  const latencyMs = Date.now() - startedAt;
  if (!response.ok) {
    throw new Error(`Campus Box responded with HTTP ${response.status}`);
  }
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  return { ok: true, latencyMs, url, data };
};

// ─── Teachers ───────────────────────────────────────────────────────────────

export const getInstituteTeachers = async () => {
  const response = await fetch(`${BASE_URL}/institute/teachers`, {
    method: 'GET',
    headers: authHeaders(),
  });
  return parseResponse(response, 'Failed to load teachers');
};

export const createInstituteTeacher = async (payload) => {
  const response = await fetch(`${BASE_URL}/institute/teachers`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(payload),
  });
  return parseResponse(response, 'Failed to add teacher');
};

export const updateInstituteTeacher = async (teacherId, payload) => {
  const response = await fetch(`${BASE_URL}/institute/teachers/${teacherId}`, {
    method: 'PATCH',
    headers: authHeaders(),
    body: JSON.stringify(payload),
  });
  return parseResponse(response, 'Failed to update teacher');
};

// ─── Students ───────────────────────────────────────────────────────────────

export const getInstituteStudents = async ({ search = '', status = '' } = {}) => {
  const params = new URLSearchParams();
  if (search.trim()) params.set('q', search.trim());
  if (status && status !== 'all') params.set('status', status);
  const qs = params.toString();
  const response = await fetch(`${BASE_URL}/institute/students${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    headers: authHeaders(),
  });
  return parseResponse(response, 'Failed to load students');
};

export const bulkImportInstituteStudents = async (students) => {
  const response = await fetch(`${BASE_URL}/institute/students`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ students }),
  });
  return parseResponse(response, 'Failed to import students');
};

export const updateInstituteStudent = async (studentId, payload) => {
  const response = await fetch(`${BASE_URL}/institute/students/${studentId}`, {
    method: 'PATCH',
    headers: authHeaders(),
    body: JSON.stringify(payload),
  });
  return parseResponse(response, 'Failed to update student');
};

// ─── Classrooms ─────────────────────────────────────────────────────────────

export const getInstituteClassrooms = async () => {
  const response = await fetch(`${BASE_URL}/institute/classrooms`, {
    method: 'GET',
    headers: authHeaders(),
  });
  return parseResponse(response, 'Failed to load classrooms');
};

export const updateInstituteClassroom = async (classId, payload) => {
  const response = await fetch(`${BASE_URL}/institute/classrooms/${classId}`, {
    method: 'PATCH',
    headers: authHeaders(),
    body: JSON.stringify(payload),
  });
  return parseResponse(response, 'Failed to update classroom');
};

// ─── Settings & Policies ────────────────────────────────────────────────────

export const getInstituteSettings = async () => {
  const response = await fetch(`${BASE_URL}/institute/settings`, {
    method: 'GET',
    headers: authHeaders(),
  });
  return parseResponse(response, 'Failed to load institute settings');
};

export const updateInstituteSettings = async (payload) => {
  const response = await fetch(`${BASE_URL}/institute/settings`, {
    method: 'PATCH',
    headers: authHeaders(),
    body: JSON.stringify(payload),
  });
  return parseResponse(response, 'Failed to save institute settings');
};

// ─── Institute Relationship Graph (institute_admin) ─────────────────────────

export const getInstituteGraph = async () => {
  const response = await fetch(`${BASE_URL}/institute/graph`, {
    method: 'GET',
    headers: authHeaders(),
  });
  return parseResponse(response, 'Failed to load institute graph');
};

// ─── Global Admin Institute Management & Graph ──────────────────────────────

export const getAdminInstitutes = async () => {
  const response = await fetch(`${BASE_URL}/admin/institutes`, {
    method: 'GET',
    headers: adminAuthHeaders(),
  });
  return parseResponse(response, 'Failed to load institutes');
};

export const createAdminInstitute = async (payload) => {
  const response = await fetch(`${BASE_URL}/admin/institutes`, {
    method: 'POST',
    headers: adminAuthHeaders(),
    body: JSON.stringify(payload),
  });
  return parseResponse(response, 'Failed to create institute');
};

export const createAdminInstituteManager = async (instituteId, payload) => {
  const response = await fetch(`${BASE_URL}/admin/institutes/${instituteId}/managers`, {
    method: 'POST',
    headers: adminAuthHeaders(),
    body: JSON.stringify(payload),
  });
  return parseResponse(response, 'Failed to add institute manager');
};

export const createAdminInstituteTeacher = async (instituteId, payload) => {
  const response = await fetch(`${BASE_URL}/admin/institutes/${instituteId}/teachers`, {
    method: 'POST',
    headers: adminAuthHeaders(),
    body: JSON.stringify(payload),
  });
  return parseResponse(response, 'Failed to add teacher');
};

export const createAdminInstituteStudent = async (instituteId, payload) => {
  const response = await fetch(`${BASE_URL}/admin/institutes/${instituteId}/students`, {
    method: 'POST',
    headers: adminAuthHeaders(),
    body: JSON.stringify(payload),
  });
  return parseResponse(response, 'Failed to add student');
};

export const getAdminInstituteGraph = async (instituteId = '') => {
  const qs = instituteId ? `?instituteId=${encodeURIComponent(instituteId)}` : '';
  const response = await fetch(`${BASE_URL}/admin/institutes/graph${qs}`, {
    method: 'GET',
    headers: adminAuthHeaders(),
  });
  return parseResponse(response, 'Failed to load relationship graph');
};

export const patchAdminInstituteNode = async (nodeType, nodeId, payload) => {
  const response = await fetch(
    `${BASE_URL}/admin/institutes/nodes/${encodeURIComponent(nodeType)}/${encodeURIComponent(nodeId)}`,
    {
      method: 'PATCH',
      headers: adminAuthHeaders(),
      body: JSON.stringify(payload),
    },
  );
  return parseResponse(response, `Failed to update ${nodeType}`);
};

// ─── Helpers ────────────────────────────────────────────────────────────────

export const parseStudentCsv = (csvText) => {
  const lines = String(csvText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const rows = lines.map((line) => line.split(',').map((cell) => cell.trim()));
  const firstRowLower = rows[0].map((c) => c.toLowerCase());
  const hasHeader = firstRowLower.includes('email') || firstRowLower.includes('name');
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const nameIdx = hasHeader && firstRowLower.indexOf('name') !== -1 ? firstRowLower.indexOf('name') : 0;
  const emailIdx = hasHeader && firstRowLower.indexOf('email') !== -1 ? firstRowLower.indexOf('email') : 1;
  const passwordIdx = hasHeader ? firstRowLower.indexOf('password') : 2;
  const gradeIdx = hasHeader ? firstRowLower.indexOf('grade') : -1;

  return dataRows
    .map((cols) => ({
      name: cols[nameIdx] || '',
      email: (cols[emailIdx] || '').toLowerCase(),
      ...(passwordIdx >= 0 && cols[passwordIdx] ? { password: cols[passwordIdx] } : {}),
      ...(gradeIdx >= 0 && cols[gradeIdx] ? { grade: cols[gradeIdx] } : {}),
    }))
    .filter((row) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email));
};
