import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';

/**
 * Non-blocking network status pill:
 * - Shows an offline warning when `navigator.onLine` is false (app continues from cache).
 * - Shows a slow/unstable warning only after several *consecutive* network
 *   failures against our own API (single blips, cancelled requests, compile
 *   timeouts and third-party download failures never trigger it), and
 *   auto-clears via a lightweight /api/health probe once the API responds.
 * - Shows a brief green "Network connected" alert when connectivity is restored.
 */

// How many consecutive network-type failures (with no success in between)
// before the slow-network warning appears. One transient failure on a
// perfectly decent connection must not alarm the user.
const SLOW_FAILURE_THRESHOLD = 3;
const PROBE_INTERVAL_MS = 10000;
const PROBE_TIMEOUT_MS = 4000;

function isCountedNetworkFailure(error) {
  if (!error) return false;
  // Cancelled requests (unmount/navigation aborts) are not network problems.
  if (error.code === 'ERR_CANCELED' || error.name === 'CanceledError') return false;
  // Any HTTP response means the server was reachable.
  if (error.response) return false;
  const code = error.code;
  if (code !== 'ECONNABORTED' && code !== 'ERR_NETWORK' && code !== undefined) return false;

  // Only our own API counts: same hostname (any port — dev API is :5000
  // behind the :5173 vite proxy). Third-party downloads (library CDNs,
  // GitHub) failing must not blame the user's connection.
  const rawUrl = `${error.config?.baseURL || ''}${error.config?.url || ''}`;
  let pathname = rawUrl;
  try {
    const u = new URL(rawUrl, window.location.origin);
    if (u.hostname !== window.location.hostname) return false;
    pathname = u.pathname;
  } catch {
    return false;
  }
  // Compile timeouts mean the server is busy compiling, not that the
  // network is slow — compile errors already surface in the UI/console.
  if (pathname.includes('/compile')) return false;
  return true;
}

export default function NetworkStatusBanner() {
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isSlowOrUnreachable, setIsSlowOrUnreachable] = useState(false);
  const [justReconnected, setJustReconnected] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const wasOfflineRef = useRef(!isOnline);
  const reconnectTimerRef = useRef(null);
  const failureCountRef = useRef(0);
  const probeTimerRef = useRef(null);

  useEffect(() => {
    const showReconnectedToast = () => {
      setJustReconnected(true);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = setTimeout(() => {
        setJustReconnected(false);
      }, 4000);
    };

    const stopProbe = () => {
      if (probeTimerRef.current) {
        clearInterval(probeTimerRef.current);
        probeTimerRef.current = null;
      }
    };

    const clearSlowState = () => {
      failureCountRef.current = 0;
      setIsSlowOrUnreachable(false);
      setDismissed(false);
      stopProbe();
    };

    // While the warning is visible page may make no API calls for minutes
    // (e.g. idle simulator), so probe /api/health until it responds again.
    const startProbe = () => {
      if (probeTimerRef.current) return;
      probeTimerRef.current = setInterval(async () => {
        try {
          const res = await fetch('/api/health', { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
          if (res.ok) clearSlowState();
        } catch { /* still unreachable — keep warning, probe again */ }
      }, PROBE_INTERVAL_MS);
    };

    const handleOffline = () => {
      wasOfflineRef.current = true;
      setIsOnline(false);
      setIsSlowOrUnreachable(false);
      setDismissed(false);
      stopProbe();
    };

    const handleOnline = () => {
      setIsOnline(true);
      clearSlowState();
      if (wasOfflineRef.current) {
        wasOfflineRef.current = false;
        showReconnectedToast();
      }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    const interceptor = axios.interceptors.response.use(
      (response) => {
        failureCountRef.current = 0;
        setIsSlowOrUnreachable((prev) => (prev ? false : prev));
        if (wasOfflineRef.current && navigator.onLine) {
          wasOfflineRef.current = false;
          setIsOnline(true);
          showReconnectedToast();
        }
        return response;
      },
      (error) => {
        if (!navigator.onLine) {
          wasOfflineRef.current = true;
          setIsOnline(false);
          setDismissed(false);
        } else if (isCountedNetworkFailure(error)) {
          failureCountRef.current += 1;
          if (failureCountRef.current >= SLOW_FAILURE_THRESHOLD) {
            setIsSlowOrUnreachable(true);
            setDismissed(false);
            startProbe();
          }
        }
        return Promise.reject(error);
      }
    );

    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      axios.interceptors.response.eject(interceptor);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      stopProbe();
    };
  }, []);

  if (dismissed && !justReconnected) return null;
  if (isOnline && !isSlowOrUnreachable && !justReconnected) return null;

  let bg = 'rgba(245, 158, 11, 0.95)';
  let border = 'rgba(251, 191, 36, 0.6)';
  let text = 'Slow or unstable network — working from cache where available';
  let dot = '#fef3c7';

  if (!isOnline) {
    bg = 'rgba(30, 41, 59, 0.94)';
    border = 'rgba(245, 158, 11, 0.55)';
    text = 'No internet connection — running offline from local cache';
    dot = '#f59e0b';
  } else if (justReconnected) {
    bg = 'rgba(6, 78, 59, 0.94)';
    border = 'rgba(16, 185, 129, 0.6)';
    text = 'Network connected — back online';
    dot = '#34d399';
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="network-status-banner"
      className="network-status-banner"
      style={{
        position: 'fixed',
        bottom: 16,
        right: 16,
        zIndex: 9998,
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        padding: '8px 14px',
        borderRadius: '10px',
        background: bg,
        border: `1px solid ${border}`,
        color: '#f8fafc',
        fontSize: '12px',
        fontWeight: 600,
        boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
        backdropFilter: 'blur(8px)',
        maxWidth: '380px',
      }}
    >
      <span
        style={{
          width: 8,
          height: 8,
          borderRadius: '999px',
          background: dot,
          flexShrink: 0,
        }}
      />
      <span style={{ lineHeight: 1.35 }}>{text}</span>
      {!justReconnected && (
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss network notice"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'rgba(248,250,252,0.75)',
            cursor: 'pointer',
            fontSize: '14px',
            lineHeight: 1,
            padding: '0 2px',
            marginLeft: '2px',
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}
