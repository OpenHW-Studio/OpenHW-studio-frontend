import React, { Suspense, lazy, useState, useRef, useEffect } from 'react';
import { isProgrammableBoardType } from '../utils/hardwareUtils';

const BleTabContent = lazy(() => import('./BleConfigOverlay'));

const hasWifiOrEth = (type) => {
  const t = String(type || '').toLowerCase();
  // ESP32-P4 and ESP32-H2 silicon has no Wi-Fi radio (no SOC_WIFI caps);
  // their registry rows carry no-wifi-silicon and the runner Wi-Fi relay
  // stays off. Never offer a Wi-Fi gateway tab for them.
  if (t.includes('esp32p4') || t.includes('esp32-p4') || t.includes('esp32h2') || t.includes('esp32-h2')) {
    return false;
  }
  return (
    t.includes('esp32') ||
    t.includes('pico-w') ||
    t.includes('pico-2-w') ||
    t.includes('pico2-w') ||
    t.includes('pico-eth') ||
    t.includes('pico-2-eth') ||
    t.includes('stm32f4') ||
    t.includes('openhw-ap')
  );
};

const hasBle = (type) => {
  const t = String(type || '').toLowerCase();
  return (
    t.includes('esp32sc') ||
    t.includes('esp32s3') ||
    t.includes('esp32c3') ||
    t.includes('esp32c6') ||
    // BLE is proven in-browser on H2 (esp32sim-h2-ble.spec.js) and
    // S31 (esp32sim-s31-ble.spec.js); P4 has no radio and C61 has no BLE
    // cell yet.
    t.includes('esp32h2') ||
    t.includes('esp32s31') ||
    t.includes('pico-w') ||
    t.includes('pico-2-w') ||
    t.includes('pico2-w') ||
    t.includes('microbit') ||
    t === 'openhw-ble-network'
  );
};

const formatBytes = (bytes) => {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

const formatRate = (bps) => {
  const n = Math.max(0, Number(bps) || 0);
  if (n < 1024) return `${Math.round(n)} B/s`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB/s`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB/s`;
};

const NetworkPanel = ({
  comp,
  sharedBleNetworkComp,
  isRunning,
  networkStatus,
  onClose,
  onToggleGateway,
  onDownloadPcap,
  gatewayAddress,
  updateComponentAttr,
}) => {
  const panelRef = useRef(null);
  const wifiCapable = hasWifiOrEth(comp.type);
  const bleCapable = hasBle(comp.type);
  const [activeTab, setActiveTab] = useState(() => {
    try {
      const saved = window.localStorage.getItem(`openhw-net-tab-${comp.id}`);
      if (saved === 'wifi' && wifiCapable) return 'wifi';
      if (saved === 'ble' && bleCapable) return 'ble';
    } catch { /* ignore */ }
    return wifiCapable ? 'wifi' : 'ble';
  });
  const selectTab = (tab) => {
    setActiveTab(tab);
    try { window.localStorage.setItem(`openhw-net-tab-${comp.id}`, tab); } catch { /* ignore */ }
  };
  const [detectMsg, setDetectMsg] = useState('');
  const [detectStatus, setDetectStatus] = useState('idle'); // 'idle' | 'found' | 'missing'

  const currentUrl = String(comp.attrs?.gatewayUrl || comp.attrs?.netGatewayUrl || gatewayAddress || 'ws://127.0.0.1:5030/api/network-gateway');
  const portMatch = currentUrl.match(/:(\d+)/);
  const currentPort = portMatch ? portMatch[1] : '5030';

  const applyPortOrUrl = (raw) => {
    const val = String(raw || '').trim();
    if (!val) return;
    const nextUrl = /^\d+$/.test(val)
      ? `ws://127.0.0.1:${val}/api/network-gateway`
      : val;
    setDetectStatus('idle');
    setDetectMsg('');
    updateComponentAttr?.(comp.id, 'gatewayUrl', nextUrl);
    updateComponentAttr?.(comp.id, 'netGatewayUrl', nextUrl);
  };

  const handleDetectGateway = async () => {
    setDetectMsg('Scanning...');
    setDetectStatus('idle');
    const candidates = Array.from(new Set([currentPort, '5030', '5099', '5031', '5032', '5033', '5034', '5035']));
    for (const p of candidates) {
      for (const path of ['/api/status', '/health']) {
        try {
          const res = await fetch(`http://127.0.0.1:${p}${path}`, { signal: AbortSignal.timeout(600) });
          if (res.ok) {
            applyPortOrUrl(p);
            setDetectStatus('found');
            setDetectMsg(`Found :${p}`);
            return;
          }
        } catch { /* try next */ }
      }
    }
    setDetectStatus('missing');
    setDetectMsg('Not found');
  };

  useEffect(() => {
    if (networkStatus?.room) {
      try { window.localStorage.setItem('NETWORK_ROOM_CODE', networkStatus.room); } catch { /* ignore */ }
    }
  }, [networkStatus?.room]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (panelRef.current && !panelRef.current.contains(e.target)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onClose]);

  const stopPropagation = (e) => e.stopPropagation();

  return (
    <div
      ref={panelRef}
      className="openhw-net-panel"
      data-testid={`network-panel-${comp.id}`}
      data-no-canvas-scroll="true"
      onMouseDown={stopPropagation}
      onClick={stopPropagation}
      onDoubleClick={stopPropagation}
      onWheelCapture={stopPropagation}
      onWheel={stopPropagation}
      onTouchStartCapture={stopPropagation}
      onTouchMoveCapture={stopPropagation}
      style={{
        position: 'absolute',
        top: '28px',
        ...((comp.x || 0) < 260 ? { left: 0 } : { right: 0 }),
        width: activeTab === 'ble' ? '330px' : '270px',
        maxWidth: 'calc(100vw - 32px)',
        maxHeight: 'min(540px, calc(100vh - 140px))',
        overflowX: 'hidden',
        overflow: 'hidden',
        boxSizing: 'border-box',
        background: 'var(--bg2)',
        border: '1px solid var(--border)',
        borderRadius: '10px',
        boxShadow: '0 10px 28px rgba(0,0,0,0.45)',
        zIndex: 1000,
        display: 'flex',
        flexDirection: 'column',
        fontFamily: 'system-ui, -apple-system, sans-serif',
        color: 'var(--text)',
        pointerEvents: 'auto',
      }}
    >
      <style>{'.openhw-net-scroll::-webkit-scrollbar{display:none;}'}</style>
      {/* Two-Column Tabs (Wi-Fi | BLE) */}
      {(wifiCapable || bleCapable) && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: wifiCapable && bleCapable ? '1fr 1fr' : '1fr',
            background: 'var(--bg, #0f172a)',
            borderBottom: '1px solid var(--border)',
            flexShrink: 0,
          }}
        >
          {wifiCapable && (
            <button
              type="button"
              data-testid={`wifi-tab-${comp.id}`}
              onClick={() => selectTab('wifi')}
              style={{
                padding: '7px 10px',
                border: 'none',
                borderBottom: activeTab === 'wifi' ? '2px solid var(--accent, #3b82f6)' : '2px solid transparent',
                background: activeTab === 'wifi' ? 'var(--card)' : 'transparent',
                color: activeTab === 'wifi' ? 'var(--text)' : 'var(--text2)',
                fontWeight: 700,
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              Wi-Fi
            </button>
          )}
          {bleCapable && (
            <button
              type="button"
              data-testid={`ble-tab-${comp.id}`}
              onClick={() => selectTab('ble')}
              style={{
                padding: '7px 10px',
                border: 'none',
                borderBottom: activeTab === 'ble' ? '2px solid #3b82f6' : '2px solid transparent',
                background: activeTab === 'ble' ? 'var(--card)' : 'transparent',
                color: activeTab === 'ble' ? 'var(--text)' : 'var(--text2)',
                fontWeight: 700,
                fontSize: '12px',
                cursor: 'pointer',
              }}
            >
              BLE
            </button>
          )}
        </div>
      )}

      <div
        className="openhw-net-scroll"
        onWheelCapture={stopPropagation}
        onWheel={stopPropagation}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          overscrollBehavior: 'contain',
          touchAction: 'pan-y',
          scrollbarWidth: 'none',
          msOverflowStyle: 'none',
        }}
      >
      {activeTab === 'ble' && bleCapable ? (
        <Suspense fallback={<div style={{ padding: '12px', fontSize: '12px', color: 'var(--text2)' }}>Loading BLE config…</div>}>
          <BleTabContent
            comp={comp}
            sharedBleNetworkComp={sharedBleNetworkComp}
            isRunning={isRunning}
            updateComponentAttr={updateComponentAttr}
          />
        </Suspense>
      ) : (
        <>
      {/* Header: TX / RX Totals & Mode Badge */}
      <div
        style={{
          background: 'var(--card)',
          borderBottom: '1px solid var(--border)',
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: '12px',
          fontWeight: 600,
        }}
      >
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
          <span title="Total Transmitted" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
            {formatBytes(networkStatus.txBytes)}
          </span>
          <span title="Total Received" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--green, #22c55e)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14M19 12l-7 7-7-7" /></svg>
            {formatBytes(networkStatus.rxBytes)}
          </span>
        </div>
        <span style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: networkStatus.isPrivate ? 'var(--accent)' : 'var(--text2)' }}>
          {networkStatus.isPrivate ? 'Private' : 'Public'}
        </span>
      </div>

      {/* Live Speed & IP */}
      <div
        style={{
          padding: '8px 14px',
          fontSize: '11px',
          color: 'var(--text2)',
          borderBottom: '1px solid var(--border)',
          fontFamily: 'JetBrains Mono, monospace',
          display: 'flex',
          flexDirection: 'column',
          gap: '4px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <span>Speed: ↑ {formatRate(networkStatus.txRate)}</span>
          <span>↓ {formatRate(networkStatus.rxRate)}</span>
        </div>
        {networkStatus.isPrivate ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <span>Port Forward:</span>
            {networkStatus.portForward ? (
              <a
                href={networkStatus.portForward}
                target="_blank"
                rel="noopener noreferrer"
                data-testid={`network-port-forward-${comp.id}`}
                onClick={(e) => e.stopPropagation()}
                style={{
                  color: '#60a5fa',
                  textDecoration: 'underline',
                  fontWeight: 600,
                  maxWidth: '155px',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={`Open ${networkStatus.portForward} in new tab`}
              >
                {networkStatus.portForward}
              </a>
            ) : (
              <span style={{ color: 'var(--text3, #94a3b8)' }}>Waiting for DHCP…</span>
            )}
          </div>
        ) : (
          <div>Gateway: {gatewayAddress}</div>
        )}
        {networkStatus.ip ? <div>Board IP: {networkStatus.ip}</div> : null}
        {networkStatus.room ? <div data-testid={`network-room-${comp.id}`}>Room: {networkStatus.room}</div> : null}
      </div>

      {/* Private / Public Gateway Toggle */}
      <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--border)' }}>
        <button
          type="button"
          data-testid={`network-gateway-toggle-${comp.id}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleGateway(!networkStatus.isPrivate);
          }}
          style={{
            width: '100%',
            background: 'var(--accent)',
            color: '#fff',
            border: 'none',
            padding: '8px 10px',
            borderRadius: '6px',
            fontWeight: 700,
            fontSize: '11px',
            cursor: 'pointer',
            textTransform: 'uppercase',
            letterSpacing: '0.4px',
          }}
        >
          {networkStatus.isPrivate ? 'Switch to Public Gateway' : 'Switch to Private Gateway'}
        </button>

        {networkStatus.isPrivate && (
          <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--text3, #94a3b8)' }}>
              <span>Private Gateway Port / URL</span>
              {detectMsg && <span style={{ color: '#60a5fa' }}>{detectMsg}</span>}
            </div>
            <div style={{ display: 'flex', gap: '6px' }}>
              <input
                type="text"
                data-testid={`network-private-port-${comp.id}`}
                value={currentPort}
                placeholder="5030"
                onChange={(e) => applyPortOrUrl(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: '5px 8px',
                  borderRadius: '5px',
                  background: 'var(--bg, #0f172a)',
                  color: 'var(--text, #f8fafc)',
                  border: '1px solid var(--border, #334155)',
                  fontSize: '11px',
                  fontFamily: 'JetBrains Mono, monospace',
                }}
              />
              <button
                type="button"
                data-testid={`network-detect-port-${comp.id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  handleDetectGateway();
                }}
                style={{
                  background:
                    detectStatus === 'found'
                      ? '#16a34a'
                      : detectStatus === 'missing'
                        ? '#dc2626'
                        : '#ffffff',
                  color: detectStatus === 'idle' ? '#0f172a' : '#ffffff',
                  border:
                    detectStatus === 'found'
                      ? '1px solid #15803d'
                      : detectStatus === 'missing'
                        ? '1px solid #b91c1c'
                        : '1px solid #cbd5e1',
                  borderRadius: '5px',
                  padding: '5px 8px',
                  fontSize: '11px',
                  cursor: 'pointer',
                  fontWeight: 600,
                }}
                title="Auto-detect running openhw-gw port"
              >
                Detect
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Actions */}
      <div style={{ padding: '6px 0' }}>
        <button
          type="button"
          data-testid={`network-download-pcap-${comp.id}`}
          onClick={(e) => {
            e.stopPropagation();
            onDownloadPcap?.(comp.id);
            onClose();
          }}
          style={{
            width: '100%',
            background: 'transparent',
            color: 'var(--text)',
            border: 'none',
            padding: '9px 14px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            cursor: 'pointer',
            fontSize: '13px',
            textAlign: 'left',
          }}
          className="hover:bg-[var(--card)]"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
          Download PCAP file
        </button>
      </div>
        </>
      )}
      </div>
    </div>
  );
};

// --- Overlay anchor layering -------------------------------------------------
// Scene components stack by base z (image 0, breadboard 2, others 5; selected
// 10) with DOM order breaking ties. These overlay buttons render in a top
// layer (zIndex 15) so they stay clickable, but an anchor corner covered by
// a component stacked above the board would draw the button on top of that
// other component (e.g. a board's gear printed on an overlapping display).
// Pick the first corner (TR, TL, BR, BL) whose button rect is not covered by
// anything stacked above this component; null means every corner is covered.
const overlayBaseZ = (c) => {
  const t = String(c?.type || '');
  if (t === 'openhw-image') return 0;
  if (t.startsWith('wokwi-breadboard') || t.startsWith('openhw-breadboard')) return 2;
  return 5;
};
const overlayRect = (c) => {
  const x = Number(c?.x) || 0;
  const y = Number(c?.y) || 0;
  const w = Number(c?.w) || 60;
  const h = Number(c?.h) || 60;
  const rot = Number(c?.rotation) || 0;
  if (rot === 90 || rot === 270) {
    const cx = x + w / 2;
    const cy = y + h / 2;
    return { x: cx - h / 2, y: cy - w / 2, w: h, h: w };
  }
  return { x, y, w, h };
};
const rectsOverlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const findVisibleAnchor = (comp, allComps, rightInset, occupied = []) => {
  const r = overlayRect(comp);
  const idx = (allComps || []).findIndex((c) => c.id === comp.id);
  const baseZ = overlayBaseZ(comp);
  const coverers = (allComps || [])
    .filter((c, i) => {
      if (c.id === comp.id || c.isGhost) return false;
      const z = overlayBaseZ(c);
      return z > baseZ || (z === baseZ && i > idx);
    })
    .map(overlayRect);
  const corners = [
    { left: r.x + r.w - rightInset, top: r.y - 10 },
    { left: r.x - 14, top: r.y - 10 },
    { left: r.x + r.w - rightInset, top: r.y + r.h - 10 },
    { left: r.x - 14, top: r.y + r.h - 10 },
  ];
  for (const corner of corners) {
    const btn = { x: corner.left, y: corner.top, w: 24, h: 24 };
    if (occupied.some((o) => rectsOverlap(btn, o))) continue;
    if (coverers.some((cr) => rectsOverlap(btn, cr))) continue;
    return corner;
  }
  return null;
};

export const NetworkComponentOverlay = React.memo(({
  components,
  isRunning,
  updateComponentAttr,
}) => {
  const [activeMenuCompId, setActiveMenuCompId] = useState(null);
  const [boardStats, setBoardStats] = useState({});
  const lastSampleRef = useRef({});
  const bleNetComp = (components || []).find((c) => String(c?.type || '').toLowerCase() === 'openhw-ble-network') || null;
  const bleNetDevicesRaw = bleNetComp?.attrs?.bleVirtualDevices;

  useEffect(() => {
    if (!isRunning || !bleNetComp) return;
    let list = [];
    try {
      const parsed = typeof bleNetDevicesRaw === 'string' ? JSON.parse(bleNetDevicesRaw) : (Array.isArray(bleNetDevicesRaw) ? bleNetDevicesRaw : []);
      if (Array.isArray(parsed)) {
        list = parsed.map((d) => ({ ...d, x: d?.x ?? Number(bleNetComp.x ?? 120), y: d?.y ?? Number(bleNetComp.y ?? 120) }));
      }
    } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('network:update-ble-devices', { detail: { devices: list } }));
  }, [isRunning, bleNetComp?.id, bleNetComp?.x, bleNetComp?.y, bleNetDevicesRaw]);

  useEffect(() => {
    if (!isRunning) {
      lastSampleRef.current = {};
      setBoardStats((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return undefined;
    }
    const handleStats = (e) => {
      const boardId = e.detail?.boardId;
      if (!boardId) return;
      const stats = e.detail.status || e.detail;
      const txBytes = Number(stats.txBytes) || 0;
      const rxBytes = Number(stats.rxBytes) || 0;
      const now = Date.now();
      const prevSample = lastSampleRef.current[boardId];
      let txRate = 0;
      let rxRate = 0;
      if (prevSample && now > prevSample.at) {
        const dt = (now - prevSample.at) / 1000;
        txRate = Math.max(0, (txBytes - prevSample.txBytes) / dt);
        rxRate = Math.max(0, (rxBytes - prevSample.rxBytes) / dt);
      }
      lastSampleRef.current[boardId] = { txBytes, rxBytes, at: now };
      setBoardStats((prev) => {
        const cur = prev[boardId];
        const nextIp = stats.ip || cur?.ip || '';
        const nextPf = stats.portForward || cur?.portForward || '';
        const nextUp = stats.up ?? cur?.up ?? false;
        if (
          cur &&
          cur.txBytes === txBytes &&
          cur.rxBytes === rxBytes &&
          cur.txRate === txRate &&
          cur.rxRate === rxRate &&
          cur.ip === nextIp &&
          cur.portForward === nextPf &&
          cur.up === nextUp
        ) {
          return prev;
        }
        return {
          ...prev,
          [boardId]: {
            txBytes,
            rxBytes,
            txRate,
            rxRate,
            ip: nextIp,
            portForward: nextPf,
            up: nextUp,
          },
        };
      });
    };
    window.addEventListener('OPENHW_WIFI_STATS', handleStats);
    return () => window.removeEventListener('OPENHW_WIFI_STATS', handleStats);
  }, [isRunning]);

  useEffect(() => {
    const onClosePanels = (e) => {
      if (e?.detail?.except !== 'network') setActiveMenuCompId(null);
    };
    window.addEventListener('openhw:close-floating-panels', onClosePanels);
    return () => window.removeEventListener('openhw:close-floating-panels', onClosePanels);
  }, []);

  const networkCapableComps = (components || []).filter((c) => hasWifiOrEth(c.type) || hasBle(c.type));
  const programmableComps = (components || []).filter((c) => isProgrammableBoardType(c.type));

  if (networkCapableComps.length === 0 && programmableComps.length === 0) return null;

  const isLoopbackUrl = (u) => /^wss?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(String(u || '').trim());

  const handleToggleGateway = (compId, isPrivate) => {
    const comp = (components || []).find((c) => c.id === compId);
    const existingUrl = String(comp?.attrs?.gatewayUrl || comp?.attrs?.netGatewayUrl || '').trim();
    updateComponentAttr?.(compId, 'privateGateway', isPrivate ? 'true' : 'false');
    updateComponentAttr?.(compId, 'gateway', '1');
    if (isPrivate) {
      const nextUrl = existingUrl || 'ws://127.0.0.1:5030/api/network-gateway';
      updateComponentAttr?.(compId, 'gatewayUrl', nextUrl);
      updateComponentAttr?.(compId, 'netGatewayUrl', nextUrl);
    } else if (isLoopbackUrl(existingUrl)) {
      updateComponentAttr?.(compId, 'gatewayUrl', '');
      updateComponentAttr?.(compId, 'netGatewayUrl', '');
    }
  };

  const handleDownloadPcap = (compId) => {
    window.dispatchEvent(new CustomEvent('network:download-pcap', {
      detail: { componentId: compId },
    }));
    setActiveMenuCompId(null);
  };

  const resolveGatewayAddress = (isPrivate) => {
    if (isPrivate) {
      return 'ws://127.0.0.1:5030/api/network-gateway';
    }
    const envUrl = import.meta.env?.VITE_PUBLIC_GATEWAY_URL || import.meta.env?.VITE_GATEWAY_URL;
    if (envUrl) return envUrl;
    if (typeof window !== 'undefined' && window.location?.hostname && !/^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname)) {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${window.location.host}/api/network-gateway`;
    }
    return 'ws://127.0.0.1:5030/api/network-gateway';
  };

  return (
    <>
      {networkCapableComps.map((comp) => {
        const isMenuOpen = activeMenuCompId === comp.id;
        // Single source of truth matching the worker runners: `gateway: "1"` only
        // opts the board into networking; `privateGateway: "true"` selects Private mode.
        const isPrivate = String(comp.attrs?.privateGateway ?? '') === 'true';
        const st = boardStats[comp.id] || {};
        const gearAnchor = isProgrammableBoardType(comp.type) ? findVisibleAnchor(comp, components, 10) : null;
        const anchor = isMenuOpen
          ? { left: (comp.x || 0) + (comp.w || 60) - 38, top: (comp.y || 0) - 10 }
          : findVisibleAnchor(comp, components, 38, gearAnchor ? [{ x: gearAnchor.left, y: gearAnchor.top, w: 24, h: 24 }] : []);
        if (!anchor) return null;
        const compRect = overlayRect(comp);
        return (
          <div
            key={`wifi-overlay-${comp.id}`}
            data-comp-overlay={comp.id}
            data-comp-overlay-ox={anchor.left - compRect.x}
            data-comp-overlay-oy={anchor.top - compRect.y}
            style={{
              position: 'absolute',
              left: anchor.left,
              top: anchor.top,
              zIndex: isMenuOpen ? 1500 : 15,
            }}
          >
            <button
              type="button"
              data-testid={`network-overlay-btn-${comp.id}`}
              onClick={(e) => {
                e.stopPropagation();
                if (!isMenuOpen) {
                  window.dispatchEvent(new CustomEvent('openhw:close-floating-panels', { detail: { except: 'network' } }));
                }
                setActiveMenuCompId(isMenuOpen ? null : comp.id);
              }}
              onMouseDown={(e) => e.stopPropagation()}
              style={{
                background: isMenuOpen ? 'var(--accent)' : (st.up ? '#16a34a' : '#334155'),
                color: '#fff',
                borderRadius: '50%',
                width: '24px',
                height: '24px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: '0 2px 8px rgba(0,0,0,0.35)',
                border: '2px solid var(--bg2)',
                padding: 0,
              }}
              title="Network Status & PCAP"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12.55a11 11 0 0 1 14.08 0" />
                <path d="M1.42 9a16 16 0 0 1 21.16 0" />
                <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
                <line x1="12" y1="20" x2="12.01" y2="20" />
              </svg>
            </button>

            {isMenuOpen && (
              <NetworkPanel
                comp={comp}
                sharedBleNetworkComp={components.find((c) => String(c?.type || '').toLowerCase() === 'openhw-ble-network') || null}
                isRunning={isRunning}
                gatewayAddress={resolveGatewayAddress(isPrivate)}
                networkStatus={{
                  txBytes: st.txBytes || 0,
                  rxBytes: st.rxBytes || 0,
                  txRate: st.txRate || 0,
                  rxRate: st.rxRate || 0,
                  ip: st.ip || '',
                  portForward: st.portForward || '',
                  room: st.room || '',
                  isPrivate,
                }}
                onClose={() => setActiveMenuCompId(null)}
                onToggleGateway={(nextPrivate) => handleToggleGateway(comp.id, nextPrivate)}
                onDownloadPcap={handleDownloadPcap}
                updateComponentAttr={updateComponentAttr}
              />
            )}
          </div>
        );
      })}
      {programmableComps.map((comp) => {
        const anchor = findVisibleAnchor(comp, components, 10);
        if (!anchor) return null;
        const compRect = overlayRect(comp);
        return (
        <div
          key={`board-cfg-overlay-${comp.id}`}
          data-comp-overlay={comp.id}
          data-comp-overlay-ox={anchor.left - compRect.x}
          data-comp-overlay-oy={anchor.top - compRect.y}
          style={{
            position: 'absolute',
            left: anchor.left,
            top: anchor.top,
            zIndex: 15,
          }}
        >
          <button
            type="button"
            data-testid={`board-config-btn-${comp.id}`}
            onClick={(e) => {
              e.stopPropagation();
              window.dispatchEvent(new CustomEvent('openhw:open-board-config', { detail: { compId: comp.id } }));
            }}
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              background: '#334155',
              color: '#fff',
              borderRadius: '50%',
              width: '24px',
              height: '24px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              boxShadow: '0 2px 8px rgba(0,0,0,0.35)',
              border: '2px solid var(--bg2)',
              padding: 0,
            }}
            title="Board Options, Filesystem & Firmware"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
            </svg>
          </button>
        </div>
        );
      })}
    </>
  );
});

