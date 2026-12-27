import React, { useState } from 'react';
import {
  DEFAULT_PROBE_TIMEOUT_MS,
  probeCampusHealth,
  resolveCampusJoinCode,
  setManualCampusUrl,
} from '../config/serverRouting';

export const DEFAULT_CLOUD_APP_URL = 'https://openhw-studio.fossee.in';

export interface CampusOfflineBannerProps {
  /** The unreachable campus server URL (e.g. `http://openhw-campus.local:5000`). */
  serverUrl?: string | null;
  /** Cloud web app URL used by "Connect to OpenHW Cloud". */
  cloudUrl?: string;
  /** Health probe timeout in ms (defaults to 1500). */
  timeoutMs?: number;
  /** Optional custom fetch implementation (useful for unit tests). */
  fetchImpl?: typeof fetch;
  /** Called when the school server responds healthy on retry. */
  onRetrySuccess?: (serverUrl: string) => void;
  /** Called when the user selects "Connect to OpenHW Cloud". */
  onUseCloud?: (cloudUrl: string) => void;
  /** Called when the user selects "Work Offline (Simulator Only)". */
  onWorkOffline?: () => void;
  /** Optional dismiss handler for banner mode. */
  onDismiss?: () => void;
}

/**
 * Recovery UI shown when a configured School LAN Campus Server is unreachable.
 * Provides three actions:
 *   1. Retry School Server
 *   2. Connect to OpenHW Cloud
 *   3. Work Offline (Simulator Only)
 */
export function CampusOfflineBanner({
  serverUrl,
  cloudUrl = DEFAULT_CLOUD_APP_URL,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  fetchImpl,
  onRetrySuccess,
  onUseCloud,
  onWorkOffline,
  onDismiss,
}: CampusOfflineBannerProps) {
  const [retrying, setRetrying] = useState(false);
  const [schoolCode, setSchoolCode] = useState('');
  const [resolvingCode, setResolvingCode] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const handleRetry = async () => {
    const target = serverUrl || (typeof window !== 'undefined' ? window.location.origin : '');
    if (!target || retrying) return;

    setRetrying(true);
    setStatusMessage('Checking school server…');

    try {
      const result = await probeCampusHealth(target, { timeoutMs, fetchImpl });
      if (result.ok) {
        setStatusMessage('School server is back online.');
        if (onRetrySuccess) {
          onRetrySuccess(target);
        } else if (typeof window !== 'undefined') {
          window.location.reload();
        }
      } else {
        setStatusMessage(result.error || 'School server is still unreachable.');
      }
    } finally {
      setRetrying(false);
    }
  };

  const handleUseCloud = () => {
    setManualCampusUrl(null);
    if (onUseCloud) {
      onUseCloud(cloudUrl);
    } else if (typeof window !== 'undefined') {
      window.location.assign(cloudUrl);
    }
  };

  const handleWorkOffline = () => {
    if (onWorkOffline) {
      onWorkOffline();
    } else if (typeof window !== 'undefined') {
      window.location.assign('/simulator?offline=1');
    }
  };

  const handleResolveCode = async () => {
    if (resolvingCode) return;
    setResolvingCode(true);
    setStatusMessage('Looking up school code…');
    try {
      const resolved = await resolveCampusJoinCode(schoolCode, {
        cloudUrl: `${cloudUrl.replace(/\/+$/, '')}/api`,
        fetchImpl,
      });
      if (!resolved.ok || !resolved.lanServerUrl) {
        setStatusMessage(resolved.error || 'Could not resolve school code.');
        return;
      }
      setManualCampusUrl(resolved.lanServerUrl);
      setStatusMessage(
        resolved.classroomName
          ? `Connected to ${resolved.classroomName} (${resolved.lanServerUrl}).`
          : `Saved school server ${resolved.lanServerUrl}.`,
      );
      if (onRetrySuccess) {
        onRetrySuccess(resolved.lanServerUrl);
      }
    } finally {
      setResolvingCode(false);
    }
  };

  return (
    <div
      role="alert"
      aria-live="assertive"
      data-testid="campus-offline-banner"
      style={{
        position: 'fixed',
        bottom: 16,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 9999,
        width: 'min(94vw, 560px)',
        padding: '16px 18px',
        borderRadius: '14px',
        background: 'rgba(15, 23, 42, 0.96)',
        border: '1px solid rgba(245, 158, 11, 0.55)',
        color: '#f8fafc',
        boxShadow: '0 16px 40px rgba(0, 0, 0, 0.4)',
        backdropFilter: 'blur(10px)',
        fontFamily: 'inherit',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: '12px',
          marginBottom: '10px',
        }}
      >
        <div>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              fontSize: '14px',
              fontWeight: 700,
              color: '#fef3c7',
            }}
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: '#f59e0b',
                display: 'inline-block',
              }}
            />
            School Server Offline
          </div>
          <p
            style={{
              margin: '4px 0 0',
              fontSize: '12px',
              lineHeight: 1.45,
              color: '#cbd5e1',
            }}
          >
            {serverUrl
              ? `Could not reach ${serverUrl}. Choose how you would like to continue.`
              : 'Could not reach your school LAN server. Choose how you would like to continue.'}
          </p>
        </div>

        {onDismiss && (
          <button
            type="button"
            aria-label="Dismiss"
            onClick={onDismiss}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#94a3b8',
              cursor: 'pointer',
              fontSize: '16px',
              lineHeight: 1,
              padding: '2px 4px',
            }}
          >
            ×
          </button>
        )}
      </div>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '8px',
        }}
      >
        <button
          type="button"
          data-testid="campus-retry-btn"
          onClick={handleRetry}
          disabled={retrying}
          style={{
            padding: '8px 12px',
            borderRadius: '8px',
            border: '1px solid transparent',
            background: '#0ea5e9',
            color: '#ffffff',
            fontSize: '12px',
            fontWeight: 600,
            cursor: retrying ? 'wait' : 'pointer',
            opacity: retrying ? 0.7 : 1,
          }}
        >
          {retrying ? 'Retrying…' : 'Retry School Server'}
        </button>

        <button
          type="button"
          data-testid="campus-cloud-btn"
          onClick={handleUseCloud}
          style={{
            padding: '8px 12px',
            borderRadius: '8px',
            border: '1px solid rgba(148, 163, 184, 0.35)',
            background: '#1e293b',
            color: '#f8fafc',
            fontSize: '12px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          Connect to OpenHW Cloud
        </button>

        <button
          type="button"
          data-testid="campus-offline-btn"
          onClick={handleWorkOffline}
          style={{
            padding: '8px 12px',
            borderRadius: '8px',
            border: '1px solid rgba(148, 163, 184, 0.3)',
            background: 'transparent',
            color: '#cbd5e1',
            fontSize: '12px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          Work Offline (Simulator Only)
        </button>
      </div>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '8px',
          marginTop: '10px',
          alignItems: 'center',
        }}
      >
        <input
          type="text"
          inputMode="numeric"
          maxLength={6}
          data-testid="campus-code-input"
          aria-label="6-digit school code"
          placeholder="6-digit school code"
          value={schoolCode}
          onChange={(e) => setSchoolCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          style={{
            flex: '1 1 150px',
            minWidth: '140px',
            padding: '7px 10px',
            borderRadius: '8px',
            border: '1px solid rgba(148, 163, 184, 0.35)',
            background: 'rgba(15, 23, 42, 0.7)',
            color: '#f8fafc',
            fontSize: '12px',
            letterSpacing: '0.08em',
          }}
        />
        <button
          type="button"
          data-testid="campus-code-submit-btn"
          onClick={handleResolveCode}
          disabled={resolvingCode || schoolCode.length !== 6}
          style={{
            padding: '7px 12px',
            borderRadius: '8px',
            border: '1px solid rgba(56, 189, 248, 0.45)',
            background: 'rgba(14, 165, 233, 0.18)',
            color: '#e0f2fe',
            fontSize: '12px',
            fontWeight: 600,
            cursor: resolvingCode || schoolCode.length !== 6 ? 'not-allowed' : 'pointer',
            opacity: resolvingCode || schoolCode.length !== 6 ? 0.6 : 1,
          }}
        >
          {resolvingCode ? 'Joining…' : 'Use Code'}
        </button>
      </div>

      {statusMessage && (
        <div
          data-testid="campus-offline-status"
          style={{
            marginTop: '8px',
            fontSize: '11px',
            color: '#94a3b8',
          }}
        >
          {statusMessage}
        </div>
      )}
    </div>
  );
}

export default CampusOfflineBanner;
