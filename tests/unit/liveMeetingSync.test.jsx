import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import React from 'react';
import { buildLiveSimulationWsUrl } from '../../src/services/simulatorService.js';
import { useEntryLoadEffects } from '../../src/pages/simulationpage/hooks/useEntryLoadEffects.js';
import { useLiveMeeting } from '../../src/pages/simulationpage/hooks/useLiveMeeting.js';
import { CAMPUS_STORAGE_KEY } from '../../src/config/serverRouting';

vi.mock('../../src/services/simulatorService.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    fetchLiveSimulationSession: vi.fn(async () => null),
    fetchSharedSimulation: vi.fn(async () => null),
  };
});

class MockWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = MockWebSocket.OPEN;
    this.sent = [];
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    MockWebSocket.instances.push(this);
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }

  close(code = 1000, reason = '') {
    this.readyState = MockWebSocket.CLOSED;
    if (this.onclose) this.onclose({ code, reason });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  MockWebSocket.instances = [];
  vi.stubGlobal('WebSocket', MockWebSocket);
  window.localStorage.clear();
  window.localStorage.setItem('openhw_token', 'student-jwt-123');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function LiveWsHarness({
  onStatus,
  onSnapshot,
  onSimState,
  clientId = 'tab-student-1',
  isLiveTeacher = false,
}) {
  const liveSocketRef = React.useRef(null);
  const liveClientIdRef = React.useRef(clientId);
  const currentProjectIdRef = React.useRef(null);
  const lastCompiledRef = React.useRef(null);
  const justSharedRef = React.useRef(null);

  useEntryLoadEffects({
    assessmentMode: false,
    projectName: '',
    shareId: '',
    liveSessionCode: 'ROOM42',
    assessmentParams: new URLSearchParams(),
    user: { id: 'u1', email: 's@school.edu' },
    handleLoadProject: () => {},
    setRestoreProjectPrompt: () => {},
    location: { state: null },
    justSharedRef,
    setBoard: () => {},
    setCode: () => {},
    setComponents: () => {},
    setWires: () => {},
    setProjectFiles: () => {},
    setOpenCodeTabs: () => {},
    setActiveCodeFileId: () => {},
    setCurrentProjectId: () => {},
    currentProjectIdRef,
    setCurrentProjectName: () => {},
    setHistory: () => {},
    lastCompiledRef,
    token: 'student-jwt-123',
    setLiveMeetingShareCode: () => {},
    setLiveMeetingMeta: () => {},
    setLiveMeetingParticipantCounts: () => {},
    setLiveGrantedEditorIds: () => {},
    setLiveGrantedEditors: () => {},
    setLivePendingEditRequests: () => {},
    setLiveMeetingStatus: onStatus,
    isLiveTeacher,
    applyLiveMeetingSnapshot: onSnapshot,
    applyRemoteSimulationState: onSimState,
    liveClientIdRef,
    liveMeetingMode: true,
    liveSocketRef,
    currentLiveUserId: 'u1',
    setLiveEditRequestPending: () => {},
  });

  return null;
}

describe('Live Meeting WS & Play/Stop Sync', () => {
  it('buildLiveSimulationWsUrl attaches sessionCode, role, token, clientId and respects Campus LAN URL', () => {
    window.localStorage.setItem(CAMPUS_STORAGE_KEY, 'http://openhw-campus.local:5000');
    const urlStr = buildLiveSimulationWsUrl('ABC123', 'teacher', { clientId: 'tab-9' });
    const parsed = new URL(urlStr);
    expect(parsed.protocol).toBe('ws:');
    expect(parsed.host).toBe('openhw-campus.local:5000');
    expect(parsed.pathname).toBe('/api/live-simulations/ws');
    expect(parsed.searchParams.get('sessionCode')).toBe('ABC123');
    expect(parsed.searchParams.get('role')).toBe('teacher');
    expect(parsed.searchParams.get('token')).toBe('student-jwt-123');
    expect(parsed.searchParams.get('clientId')).toBe('tab-9');
  });

  it('sends session:ping keepalive, reconnects on unexpected drop, and stops after session:ended', () => {
    const onStatus = vi.fn();
    render(
      <LiveWsHarness onStatus={onStatus} onSnapshot={vi.fn()} onSimState={vi.fn()} />,
    );

    expect(MockWebSocket.instances).toHaveLength(1);
    const ws1 = MockWebSocket.instances[0];
    act(() => ws1.onopen?.());

    // Heartbeat fires after 20s
    act(() => vi.advanceTimersByTime(20_000));
    expect(ws1.sent.some((m) => m.type === 'session:ping')).toBe(true);

    // Unexpected disconnect triggers reconnect
    act(() => ws1.close(1006, 'network blip'));
    act(() => vi.advanceTimersByTime(2_000));
    expect(MockWebSocket.instances).toHaveLength(2);

    const ws2 = MockWebSocket.instances[1];
    act(() => ws2.onopen?.());

    // Explicit session:ended prevents further reconnects
    act(() => {
      ws2.onmessage?.({ data: JSON.stringify({ type: 'session:ended' }) });
      ws2.close(1000, 'ended');
    });
    act(() => vi.advanceTimersByTime(20_000));
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(onStatus).toHaveBeenCalledWith('Session ended by host');
  });

  it('syncs remote simulation_control Play/Stop and ignores own sourceClientId echo', () => {
    const onSimState = vi.fn();
    render(
      <LiveWsHarness
        clientId="tab-student-1"
        onStatus={vi.fn()}
        onSnapshot={vi.fn()}
        onSimState={onSimState}
      />,
    );

    const ws = MockWebSocket.instances[0];
    act(() => ws.onopen?.());

    // Own echo must be ignored
    act(() => {
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'simulation_control',
          action: 'start',
          isRunning: true,
          sourceClientId: 'tab-student-1',
        }),
      });
    });
    expect(onSimState).not.toHaveBeenCalled();

    // Remote teacher start triggers local start
    act(() => {
      ws.onmessage?.({
        data: JSON.stringify({
          type: 'simulation_control',
          action: 'start',
          isRunning: true,
          sourceClientId: 'tab-teacher-99',
        }),
      });
    });
    expect(onSimState).toHaveBeenCalledWith({ isRunning: true, isPaused: false });
  });

  it('useLiveMeeting includes simulationState in snapshot and suppresses remote echo-loops', () => {
    const ws = new MockWebSocket('ws://localhost/api/live-simulations/ws');
    let hookApi;
    const remoteRun = vi.fn();

    function HookHarness() {
      const liveSocketRef = React.useRef(ws);
      const isRunningRef = React.useRef(false);
      const liveEditingDisabledRef = React.useRef(false);
      const lastLiveSyncPayloadRef = React.useRef('');
      const liveApplyingRemoteRef = React.useRef(false);
      const liveSyncTimerRef = React.useRef(null);
      const currentProjectIdRef = React.useRef(null);
      const lastCompiledRef = React.useRef(null);

      hookApi = useLiveMeeting({
        currentProjectName: 'Blink Lab',
        board: 'arduino_uno',
        components: [],
        wires: [],
        code: 'void setup() {}',
        projectFiles: [],
        openCodeTabs: [],
        activeCodeFileId: '',
        renameCodeFile: () => {},
        setBoard: () => {},
        setCode: () => {},
        setComponents: () => {},
        setWires: () => {},
        setProjectFiles: () => {},
        setOpenCodeTabs: () => {},
        setActiveCodeFileId: () => {},
        setCurrentProjectName: () => {},
        setCurrentProjectId: () => {},
        currentProjectIdRef,
        setHistory: () => {},
        lastCompiledRef,
        lastLiveSyncPayloadRef,
        liveApplyingRemoteRef,
        liveSyncTimerRef,
        liveMeetingMode: true,
        isLiveTeacher: true,
        liveGrantedEditorIds: [],
        currentLiveUserId: 't1',
        readOnly: false,
        liveSocketRef,
        setLiveEditRequestPending: () => {},
        setLiveMeetingStatus: () => {},
        isRunningRef,
        liveEditingDisabledRef,
        isRunning: false,
      });

      hookApi.remoteRunHandlerRef.current = remoteRun;
      return null;
    }

    render(<HookHarness />);

    const snapshot = hookApi.buildLiveMeetingSnapshot();
    expect(snapshot.simulationState).toMatchObject({ isRunning: false, isPaused: false });

    // Local broadcast sends simulation_control
    expect(hookApi.broadcastSimulationControl('start', { isRunning: true })).toBe(true);
    expect(ws.sent).toHaveLength(1);
    expect(ws.sent[0]).toMatchObject({ type: 'simulation_control', action: 'start', isRunning: true });

    // Remote state triggers remoteRun AND suppresses echo broadcast
    act(() => {
      hookApi.applyRemoteSimulationState({ isRunning: true, isPaused: false });
      expect(hookApi.broadcastSimulationControl('start', { isRunning: true })).toBe(false);
    });
    expect(remoteRun).toHaveBeenCalledTimes(1);
    expect(ws.sent).toHaveLength(1);
  });

  it('syncs Play/Stop across 2 participants (teacher & student), skips self-echo, and resumes after reconnect', () => {
    const teacherOnSimState = vi.fn();
    const studentOnSimState = vi.fn();

    render(
      <>
        <LiveWsHarness
          clientId="tab-teacher-1"
          isLiveTeacher
          onStatus={vi.fn()}
          onSnapshot={vi.fn()}
          onSimState={teacherOnSimState}
        />
        <LiveWsHarness
          clientId="tab-student-2"
          isLiveTeacher={false}
          onStatus={vi.fn()}
          onSnapshot={vi.fn()}
          onSimState={studentOnSimState}
        />
      </>,
    );

    expect(MockWebSocket.instances).toHaveLength(2);
    const [teacherWs, studentWs] = MockWebSocket.instances;
    act(() => {
      teacherWs.onopen?.();
      studentWs.onopen?.();
    });

    const broadcast = (payload) => {
      const raw = JSON.stringify(payload);
      MockWebSocket.instances
        .filter((sock) => sock.readyState === MockWebSocket.OPEN)
        .forEach((sock) => sock.onmessage?.({ data: raw }));
    };

    // 1. Teacher sends Play -> student receives, teacher ignores self-echo
    act(() => {
      broadcast({
        type: 'simulation_control',
        action: 'start',
        isRunning: true,
        sourceClientId: 'tab-teacher-1',
      });
    });
    expect(studentOnSimState).toHaveBeenLastCalledWith({ isRunning: true, isPaused: false });
    expect(teacherOnSimState).not.toHaveBeenCalled();

    // 2. Teacher sends Stop -> student receives
    act(() => {
      broadcast({
        type: 'simulation_control',
        action: 'stop',
        isRunning: false,
        sourceClientId: 'tab-teacher-1',
      });
    });
    expect(studentOnSimState).toHaveBeenLastCalledWith({ isRunning: false, isPaused: false });
    expect(studentOnSimState).toHaveBeenCalledTimes(2);

    // 3. Student drops unexpectedly and reconnects, then receives next Play
    act(() => studentWs.close(1006, 'wifi drop'));
    act(() => vi.advanceTimersByTime(2_000));
    expect(MockWebSocket.instances).toHaveLength(3);
    const studentReconnectedWs = MockWebSocket.instances[2];
    act(() => studentReconnectedWs.onopen?.());

    act(() => {
      broadcast({
        type: 'simulation_control',
        action: 'start',
        isRunning: true,
        sourceClientId: 'tab-teacher-1',
      });
    });
    expect(studentOnSimState).toHaveBeenCalledTimes(3);
    expect(studentOnSimState).toHaveBeenLastCalledWith({ isRunning: true, isPaused: false });
    expect(teacherOnSimState).not.toHaveBeenCalled();
  });
});
