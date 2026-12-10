import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';

/**
 * Non-blocking network status pill:
 * - Shows an offline warning when `navigator.onLine` is false (app continues from cache).
 * - Shows a slow/unstable network warning when API requests time out or fail without a response.
 * - Shows a brief green "Network connected" alert when connectivity is restored.
 */
export default function NetworkStatusBanner() {
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [isSlowOrUnreachable, setIsSlowOrUnreachable] = useState(false);
  const [justReconnected, setJustReconnected] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const wasOfflineRef = useRef(!isOnline);
  const reconnectTimerRef = useRef(null);

  useEffect(() => {
    const showReconnectedToast = () => {
      setJustReconnected(true);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = setTimeout(() => {
        setJustReconnected(false);
      }, 4000);
    };

    const handleOffline = () => {
      wasOfflineRef.current = true;
      setIsOnline(false);
      setIsSlowOrUnreachable(false);
      setDismissed(false);
    };

    const handleOnline = () => {
      setIsOnline(true);
      setIsSlowOrUnreachable(false);
      setDismissed(false);
      if (wasOfflineRef.current) {
        wasOfflineRef.current = false;
        showReconnectedToast();
      }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    const interceptor = axios.interceptors.response.use(
      (response) => {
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
        } else if (
          !error?.response ||
          error?.code === 'ECONNABORTED' ||
          error?.code === 'ERR_NETWORK'
        ) {
          setIsSlowOrUnreachable(true);
          setDismissed(false);
        }
        return Promise.reject(error);
      }
    );

    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      axios.interceptors.response.eject(interceptor);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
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
