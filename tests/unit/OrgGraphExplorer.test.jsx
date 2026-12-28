import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import OrgGraphExplorer from '../../src/components/institute/OrgGraphExplorer.jsx';
import InstitutesTab from '../../src/pages/admin/components/InstitutesTab.jsx';

const mockFetch = vi.fn();

const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const SAMPLE_GRAPH = {
  nodes: [
    {
      id: 'institute:i1',
      rawId: 'i1',
      type: 'institute',
      label: 'North High',
      subtitle: 'NORTH1',
      status: 'online',
      instituteId: 'i1',
      meta: { lanServerUrl: 'http://campus.local:5000', campusOnline: true },
    },
    {
      id: 'manager:m1',
      rawId: 'm1',
      type: 'manager',
      label: 'IT Lead',
      subtitle: 'it@north.edu',
      status: 'active',
      instituteId: 'i1',
      meta: { status: 'active' },
    },
    {
      id: 'teacher:t1',
      rawId: 't1',
      type: 'teacher',
      label: 'Ada Lovelace',
      subtitle: 'ada@north.edu',
      status: 'active',
      instituteId: 'i1',
      meta: { status: 'active' },
    },
    {
      id: 'classroom:c1',
      rawId: 'c1',
      type: 'classroom',
      label: 'Robotics 101',
      subtitle: 'ROB101',
      status: 'active',
      instituteId: 'i1',
      meta: { teacherId: 't1', archived: false },
    },
    {
      id: 'student:s1',
      rawId: 's1',
      type: 'student',
      label: 'Grace Hopper',
      subtitle: 'grace@north.edu',
      status: 'active',
      instituteId: 'i1',
      meta: { status: 'active' },
    },
  ],
  edges: [
    { id: 'e1', from: 'institute:i1', to: 'manager:m1', relation: 'manages' },
    { id: 'e2', from: 'institute:i1', to: 'teacher:t1', relation: 'employs' },
    { id: 'e3', from: 'teacher:t1', to: 'classroom:c1', relation: 'teaches' },
    { id: 'e4', from: 'classroom:c1', to: 'student:s1', relation: 'enrolled' },
  ],
  summary: { institutes: 1, managers: 1, teachers: 1, classrooms: 1, students: 1, totalNodes: 5, totalEdges: 4 },
};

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

describe('OrgGraphExplorer', () => {
  it('opens the right-hand inspector pane on node click and runs action callback', async () => {
    const onNodeAction = vi.fn(async () => {});
    render(
      <OrgGraphExplorer
        graph={SAMPLE_GRAPH}
        mode="admin"
        onNodeAction={onNodeAction}
      />,
    );

    expect(screen.queryByTestId('graph-inspector-pane')).toBeNull();

    fireEvent.click(screen.getByTestId('graph-node-student:s1'));
    expect(screen.getByTestId('graph-inspector-pane')).toBeTruthy();
    expect(screen.getByTestId('graph-inspector-pane').textContent).toContain('Grace Hopper');

    fireEvent.click(screen.getByTestId('graph-action-suspend'));
    await waitFor(() => {
      expect(onNodeAction).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'student:s1', entityId: 's1', type: 'student' }),
        { status: 'suspended' },
      );
    });
    expect(screen.getByTestId('graph-pane-message').textContent).toContain('suspended');
  });

  it('collapses and expands descendants when clicking the branch toggle badge', () => {
    render(<OrgGraphExplorer graph={SAMPLE_GRAPH} mode="admin" />);

    expect(screen.getByTestId('graph-node-student:s1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('graph-toggle-teacher:t1'));
    expect(screen.queryByTestId('graph-node-classroom:c1')).toBeNull();
    expect(screen.queryByTestId('graph-node-student:s1')).toBeNull();

    fireEvent.click(screen.getByTestId('graph-toggle-teacher:t1'));
    expect(screen.getByTestId('graph-node-classroom:c1')).toBeTruthy();
    expect(screen.getByTestId('graph-node-student:s1')).toBeTruthy();
  });

  it('closes the inspector pane when pressing Escape', () => {
    render(<OrgGraphExplorer graph={SAMPLE_GRAPH} mode="admin" />);

    fireEvent.click(screen.getByTestId('graph-node-student:s1'));
    expect(screen.getByTestId('graph-inspector-pane')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('graph-inspector-pane')).toBeNull();
  });
});

describe('InstitutesTab', () => {
  beforeEach(() => {
    window.localStorage.setItem('openhw_admin_token', 'admin-jwt-123');
  });

  it('loads institutes and graph, creates an institute, and dispatches node PATCH action', async () => {
    const showToast = vi.fn();
    mockFetch.mockImplementation(async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/admin/institutes/nodes/')) {
        return jsonResponse({ ok: true });
      }
      if (u.includes('/admin/institutes/graph')) {
        return jsonResponse(SAMPLE_GRAPH);
      }
      if (u.includes('/admin/institutes') && opts.method === 'POST') {
        return jsonResponse({ institute: { _id: 'i2', name: 'East Prep', code: 'EAST2' } });
      }
      if (u.includes('/admin/institutes')) {
        return jsonResponse({
          institutes: [
            {
              _id: 'i1',
              name: 'North High',
              code: 'NORTH1',
              campusOnline: true,
              counts: { managers: 1, teachers: 1, classrooms: 1, students: 1 },
            },
          ],
        });
      }
      return jsonResponse({});
    });

    render(<InstitutesTab showToast={showToast} />);

    await waitFor(() => {
      expect(screen.getByTestId('graph-node-institute:i1')).toBeTruthy();
    });

    // Create institute
    fireEvent.change(screen.getByTestId('create-inst-name'), { target: { value: 'East Prep' } });
    fireEvent.change(screen.getByTestId('create-inst-code'), { target: { value: 'EAST2' } });
    fireEvent.change(screen.getByTestId('create-inst-admin-email'), { target: { value: 'admin@east.edu' } });
    fireEvent.click(screen.getByTestId('create-inst-submit'));

    await waitFor(() => {
      expect(showToast).toHaveBeenCalledWith('Institute created successfully.', 'success');
    });

    // Click student node & suspend via PATCH /api/admin/institutes/nodes/student/s1
    fireEvent.click(screen.getByTestId('graph-node-student:s1'));
    fireEvent.click(screen.getByTestId('graph-action-suspend'));
    await waitFor(() => {
      const patchCall = mockFetch.mock.calls.find(([u]) => String(u).includes('/admin/institutes/nodes/student/s1'));
      expect(patchCall).toBeTruthy();
    });
  });
});
