import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CampusOfflineBanner } from '../../src/components/CampusOfflineBanner';
import { CAMPUS_STORAGE_KEY } from '../../src/config/serverRouting';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('CampusOfflineBanner', () => {
  it('renders the School Server Offline alert with all three recovery actions', () => {
    render(<CampusOfflineBanner serverUrl="http://openhw-campus.local:5000" />);

    expect(screen.getByTestId('campus-offline-banner')).toBeTruthy();
    expect(screen.getByText('School Server Offline')).toBeTruthy();
    expect(screen.getByText(/http:\/\/openhw-campus\.local:5000/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry School Server' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Connect to OpenHW Cloud' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Work Offline (Simulator Only)' })).toBeTruthy();
  });

  it('calls onRetrySuccess when Retry School Server probe succeeds', async () => {
    const onRetrySuccess = vi.fn();
    const fetchOk = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'ok', campusMode: true }),
    })) as unknown as typeof fetch;

    render(
      <CampusOfflineBanner
        serverUrl="http://openhw-campus.local:5000"
        fetchImpl={fetchOk}
        onRetrySuccess={onRetrySuccess}
      />,
    );

    fireEvent.click(screen.getByTestId('campus-retry-btn'));

    await waitFor(() => {
      expect(onRetrySuccess).toHaveBeenCalledWith('http://openhw-campus.local:5000');
    });
    expect(fetchOk).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('campus-offline-status').textContent).toContain('back online');
  });

  it('shows error status when Retry School Server probe fails', async () => {
    const onRetrySuccess = vi.fn();
    const fetchFail = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;

    render(
      <CampusOfflineBanner
        serverUrl="http://openhw-campus.local:5000"
        fetchImpl={fetchFail}
        onRetrySuccess={onRetrySuccess}
      />,
    );

    fireEvent.click(screen.getByTestId('campus-retry-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('campus-offline-status').textContent).toContain('ECONNREFUSED');
    });
    expect(onRetrySuccess).not.toHaveBeenCalled();
  });

  it('clears manual campus override and invokes onUseCloud / onWorkOffline', () => {
    window.localStorage.setItem(CAMPUS_STORAGE_KEY, 'http://openhw-campus.local:5000');
    const onUseCloud = vi.fn();
    const onWorkOffline = vi.fn();

    render(
      <CampusOfflineBanner
        serverUrl="http://openhw-campus.local:5000"
        cloudUrl="https://cloud.openhw.test"
        onUseCloud={onUseCloud}
        onWorkOffline={onWorkOffline}
      />,
    );

    fireEvent.click(screen.getByTestId('campus-cloud-btn'));
    expect(window.localStorage.getItem(CAMPUS_STORAGE_KEY)).toBeNull();
    expect(onUseCloud).toHaveBeenCalledWith('https://cloud.openhw.test');

    fireEvent.click(screen.getByTestId('campus-offline-btn'));
    expect(onWorkOffline).toHaveBeenCalledTimes(1);
  });

  it('resolves a 6-digit school code and saves lanServerUrl to localStorage', async () => {
    const onRetrySuccess = vi.fn();
    const fetchCode = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        lanServerUrl: 'https://openhw.local',
        classroomName: 'Robotics Lab',
      }),
    })) as unknown as typeof fetch;

    render(
      <CampusOfflineBanner
        serverUrl="http://old.local:5000"
        cloudUrl="https://cloud.openhw.test"
        fetchImpl={fetchCode}
        onRetrySuccess={onRetrySuccess}
      />,
    );

    const input = screen.getByTestId('campus-code-input');
    fireEvent.change(input, { target: { value: '654321' } });
    fireEvent.click(screen.getByTestId('campus-code-submit-btn'));

    await waitFor(() => {
      expect(onRetrySuccess).toHaveBeenCalledWith('https://openhw.local');
    });
    expect(window.localStorage.getItem(CAMPUS_STORAGE_KEY)).toBe('https://openhw.local');
    expect(screen.getByTestId('campus-offline-status').textContent).toContain('Robotics Lab');
  });
});
