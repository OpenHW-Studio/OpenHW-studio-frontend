import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '../../src/context/AuthContext.jsx';
import ProtectedRoute from '../../src/components/auth/ProtectedRoute.jsx';
import InstituteLoginPage from '../../src/pages/institute/InstituteLoginPage.jsx';
import InstituteDashboardPage from '../../src/pages/institute/InstituteDashboardPage.jsx';

const mockFetch = vi.fn();

const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('InstituteLoginPage', () => {
  it('completes Step 1 email/password + Step 2 6-digit Email OTP and redirects to /institute/dashboard', async () => {
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          otpRequired: true,
          pendingToken: 'pending-tok-123',
          emailMasked: 'i***@school.edu',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          token: 'jwt-inst-123',
          user: {
            id: 'u1',
            name: 'School IT Admin',
            email: 'it@school.edu',
            role: 'institute_admin',
            instituteId: 'inst-1',
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          institute: {
            _id: 'inst-1',
            name: 'North High',
            code: 'NORTH1',
            seatLimit: { teachers: 20, students: 300 },
            campusOnline: true,
          },
          counts: { teachers: 5, students: 120, classrooms: 4 },
        }),
      );

    render(
      <MemoryRouter initialEntries={['/institute/login']}>
        <AuthProvider>
          <Routes>
            <Route path="/institute/login" element={<InstituteLoginPage />} />
            <Route
              path="/institute/dashboard"
              element={
                <ProtectedRoute allowedRole="institute_admin" loginRoute="/institute/login">
                  <InstituteDashboardPage />
                </ProtectedRoute>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText(/Institute Email/i), {
      target: { value: 'it@school.edu' },
    });
    fireEvent.change(screen.getByLabelText(/Password/i), {
      target: { value: 'Secret123!' },
    });
    fireEvent.click(screen.getByTestId('institute-login-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('institute-otp-form')).toBeTruthy();
    });
    expect(screen.getByTestId('institute-login-info').textContent).toContain('i***@school.edu');

    fireEvent.change(screen.getByTestId('institute-otp-input'), {
      target: { value: '654321' },
    });
    fireEvent.click(screen.getByTestId('institute-otp-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('institute-panel-overview')).toBeTruthy();
    });
    expect(screen.getByText('North High')).toBeTruthy();
    expect(window.localStorage.getItem('openhw_token')).toBe('jwt-inst-123');
    expect(mockFetch.mock.calls[0][0]).toContain('/institute/auth/login');
    expect(mockFetch.mock.calls[1][0]).toContain('/institute/auth/verify-otp');
  });

  it('redirects unauthenticated /institute/dashboard requests to /institute/login', async () => {
    render(
      <MemoryRouter initialEntries={['/institute/dashboard']}>
        <AuthProvider>
          <Routes>
            <Route path="/institute/login" element={<InstituteLoginPage />} />
            <Route
              path="/institute/dashboard"
              element={
                <ProtectedRoute allowedRole="institute_admin" loginRoute="/institute/login">
                  <InstituteDashboardPage />
                </ProtectedRoute>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('institute-login-form')).toBeTruthy();
    });
  });

  it('supports Google credential callback into OTP step and Back button', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        otpRequired: true,
        pendingToken: 'pending-google-1',
        emailMasked: 'g***@school.edu',
      }),
    );

    render(
      <MemoryRouter initialEntries={['/institute/login']}>
        <AuthProvider>
          <InstituteLoginPage onGoogleCredential={async () => 'google-id-token-xyz'} />
        </AuthProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('institute-google-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('institute-otp-form')).toBeTruthy();
    });
    expect(mockFetch.mock.calls[0][0]).toContain('/institute/auth/google');

    fireEvent.click(screen.getByTestId('institute-otp-back'));
    expect(screen.getByTestId('institute-login-form')).toBeTruthy();
  });

  it('reads ?otpToken and scrubs sensitive OAuth query params from the URL bar', async () => {
    const replaceSpy = vi.spyOn(window.history, 'replaceState');

    render(
      <MemoryRouter initialEntries={['/institute/login?otpToken=tok-abc&emailMasked=a***%40school.edu']}>
        <AuthProvider>
          <InstituteLoginPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('institute-otp-form')).toBeTruthy();
    });
    expect(screen.getByTestId('institute-login-info').textContent).toContain('a***@school.edu');
    expect(replaceSpy).toHaveBeenCalledWith({}, document.title, '/institute/login');
    replaceSpy.mockRestore();
  });
});

describe('InstituteDashboardPage', () => {
  beforeEach(() => {
    window.localStorage.setItem('openhw_token', 'jwt-inst-admin');
    window.localStorage.setItem(
      'openhw_user',
      JSON.stringify({
        id: 'u1',
        name: 'IT Manager',
        email: 'it@school.edu',
        role: 'institute_admin',
        instituteId: 'inst-1',
      }),
    );
  });

  it('renders all 6 tabs and loads data across Overview, Campus, Teachers, Students, Classrooms, Settings', async () => {
    mockFetch.mockImplementation(async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/institute/overview')) {
        return jsonResponse({
          institute: {
            _id: 'inst-1',
            name: 'Oakridge Academy',
            code: 'OAK01',
            seatLimit: { teachers: 10, students: 200 },
            campusOnline: true,
            campusLastSeenAt: new Date().toISOString(),
          },
          counts: { teachers: 3, students: 50, classrooms: 2 },
        });
      }
      if (u.includes('/institute/campus') && opts.method === 'PATCH') {
        const body = JSON.parse(opts.body);
        return jsonResponse({
          campus: {
            lanServerUrl: body.lanServerUrl || 'http://campus.local:5000',
            campusJoinCode: body.rotateJoinCode ? '999888' : '112233',
            campusSyncToken: 'sync-secret-token',
            online: true,
          },
        });
      }
      if (u.includes('/institute/campus')) {
        return jsonResponse({
          campus: {
            lanServerUrl: 'http://campus.local:5000',
            campusJoinCode: '112233',
            campusSyncToken: 'sync-secret-token',
            online: true,
          },
        });
      }
      if (u.includes('/api/health')) {
        return jsonResponse({ status: 'ok' });
      }
      if (u.includes('/institute/teachers')) {
        return jsonResponse({
          teachers: [{ _id: 't1', name: 'Ada Lovelace', email: 'ada@school.edu', status: 'active' }],
        });
      }
      if (u.includes('/institute/students') && opts.method === 'POST') {
        return jsonResponse({ createdCount: 1, skippedCount: 0, created: [], skipped: [] });
      }
      if (u.includes('/institute/students')) {
        return jsonResponse({
          students: [{ _id: 's1', name: 'Grace Hopper', email: 'grace@school.edu', status: 'active' }],
        });
      }
      if (u.includes('/institute/classrooms')) {
        return jsonResponse({
          classrooms: [{ _id: 'c1', name: 'Robotics 101', joinCode: 'ROB101', teacher: { _id: 't1' }, archived: false }],
        });
      }
      if (u.includes('/institute/settings')) {
        return jsonResponse({
          settings: {
            name: 'Oakridge Academy',
            domain: 'oakridge.edu',
            policies: { requireCampusLan: true, allowPublicSharing: false, requireEmailOtp: true },
          },
        });
      }
      return jsonResponse({});
    });

    render(
      <MemoryRouter initialEntries={['/institute/dashboard']}>
        <AuthProvider>
          <InstituteDashboardPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    // Tab 1: Overview
    await waitFor(() => {
      expect(screen.getByText('Oakridge Academy')).toBeTruthy();
    });
    expect(screen.getByTestId('campus-status-badge').textContent).toContain('Online');
    expect(screen.getByTestId('institute-mode-pill').textContent).toContain('School LAN');

    // Tab 2: Campus Box & LAN Server
    fireEvent.click(screen.getByTestId('institute-tab-campus'));
    await waitFor(() => {
      expect(screen.getByTestId('campus-join-code').textContent).toBe('112233');
    });
    fireEvent.click(screen.getByTestId('campus-test-conn-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('campus-test-result').textContent).toContain('Connected');
    });
    fireEvent.click(screen.getByTestId('campus-rotate-code-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('campus-join-code').textContent).toBe('999888');
    });

    // Tab 3: Teachers
    fireEvent.click(screen.getByTestId('institute-tab-teachers'));
    await waitFor(() => {
      expect(screen.getByText('Ada Lovelace')).toBeTruthy();
    });

    // Tab 4: Students + Bulk CSV Import
    fireEvent.click(screen.getByTestId('institute-tab-students'));
    await waitFor(() => {
      expect(screen.getByText('Grace Hopper')).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId('student-csv-input'), {
      target: { value: 'name,email\nAlan Turing,alan@school.edu\nBad Row,not-an-email' },
    });
    expect(screen.getByTestId('student-csv-preview').textContent).toContain('1 valid row(s) ready');
    expect(screen.getByTestId('student-csv-invalid-summary').textContent).toContain('1 invalid row(s) will be skipped');
    fireEvent.click(screen.getByTestId('student-import-btn'));
    await waitFor(() => {
      expect(screen.getByText(/Imported 1 student row/)).toBeTruthy();
    });

    // Tab 5: Classrooms
    fireEvent.click(screen.getByTestId('institute-tab-classrooms'));
    await waitFor(() => {
      expect(screen.getByText('Robotics 101')).toBeTruthy();
    });

    // Tab 6: Settings & Policies
    fireEvent.click(screen.getByTestId('institute-tab-settings'));
    await waitFor(() => {
      expect(screen.getByLabelText(/Allowed Email Domain/i).value).toBe('oakridge.edu');
    });
    fireEvent.click(screen.getByTestId('save-settings-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('institute-dashboard-toast').textContent).toContain('saved');
    });
  });

  it('paginates the Students table when more than 25 students are returned', async () => {
    const manyStudents = Array.from({ length: 30 }, (_, i) => ({
      _id: `s${i + 1}`,
      name: `Student ${i + 1}`,
      email: `student${i + 1}@school.edu`,
      status: 'active',
    }));

    mockFetch.mockImplementation(async (url) => {
      const u = String(url);
      if (u.includes('/institute/overview')) {
        return jsonResponse({
          institute: { _id: 'inst-1', name: 'Big School', code: 'BIG01', campusOnline: false },
          counts: { teachers: 2, students: 30, classrooms: 1 },
        });
      }
      if (u.includes('/institute/students')) {
        return jsonResponse({ students: manyStudents });
      }
      return jsonResponse({});
    });

    render(
      <MemoryRouter initialEntries={['/institute/dashboard']}>
        <AuthProvider>
          <InstituteDashboardPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('institute-mode-pill').textContent).toContain('OpenHW Cloud');
    });

    fireEvent.click(screen.getByTestId('institute-tab-students'));
    await waitFor(() => {
      expect(screen.getByTestId('students-pagination').textContent).toContain('Showing 1–25 of 30');
    });
    expect(screen.getByText('Student 1')).toBeTruthy();
    expect(screen.queryByText('Student 26')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByTestId('students-pagination').textContent).toContain('Showing 26–30 of 30');
    expect(screen.getByText('Student 26')).toBeTruthy();
  });
});
