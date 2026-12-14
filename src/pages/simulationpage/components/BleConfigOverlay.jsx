import React, { useState } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';

export const normalizeBleMode = (attrs = {}) => {
  const raw = String(attrs.ble ?? '').trim().toLowerCase();
  if (raw === 'virtual-worker') return 'virtual-worker';
  if (raw === 'virtual') return 'virtual';
  if (raw === 'hci' || raw === '1' || raw === 'true' || raw === 'on') return 'hci';
  if (Number(attrs.bleForwardMode || 0) > 0 || String(attrs.bleBridge || '').trim()) return 'hci';
  return 'off';
};

const parseJsonArray = (val) => {
  try {
    if (Array.isArray(val)) return val;
    if (typeof val === 'string' && val.trim()) {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {
    /* ignore malformed JSON */
  }
  return [];
};

const GATT_PRESETS = [
  { label: 'Temperature (0x2A6E)', handle: 0x0015, service: '181A', uuid: 0x2a6e, props: 0x12, value: '32352E3443' },
  { label: 'Humidity (0x2A6F)', handle: 0x0017, service: '181A', uuid: 0x2a6f, props: 0x12, value: '35322E3025' },
  { label: 'Pressure (0x2A6D)', handle: 0x0019, service: '181A', uuid: 0x2a6d, props: 0x12, value: '31303133' },
  { label: 'Battery Level (0x2A19)', handle: 0x001b, service: '180F', uuid: 0x2a19, props: 0x12, value: '57' },
  { label: 'Heart Rate (0x2A37)', handle: 0x001d, service: '180D', uuid: 0x2a37, props: 0x10, value: '0048' },
  { label: 'Device Name (0x2A00)', handle: 0x001f, service: '1800', uuid: 0x2a00, props: 0x02, value: '4F70656E4857' },
  { label: 'LED / Switch (0xFFE1)', handle: 0x0021, service: 'FFE0', uuid: 0xffe1, props: 0x0a, value: '01' },
  { label: 'UART RX Write (0x0002)', handle: 0x0023, service: '6E40', uuid: 0x0002, props: 0x08, value: '4F4B' },
  { label: 'UART TX Notify (0x0003)', handle: 0x0025, service: '6E40', uuid: 0x0003, props: 0x10, value: '5265616479' },
];

const utf8ToHex = (str) =>
  Array.from(new TextEncoder().encode(str || ''))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();

const formatProps = (props) => {
  if (Array.isArray(props)) {
    const tags = props.map((x) => String(x || '').trim().charAt(0).toUpperCase()).filter(Boolean);
    return tags.length ? tags.join('/') : 'R';
  }
  const p = Number(props) || 0;
  const tags = [];
  if (p & 0x02) tags.push('R');
  if (p & 0x08 || p & 0x04) tags.push('W');
  if (p & 0x10 || p & 0x20) tags.push('N');
  return tags.length ? tags.join('/') : `0x${p.toString(16)}`;
};

const formatHexId = (val) => {
  if (typeof val === 'number' && !Number.isNaN(val)) return `0x${val.toString(16)}`;
  const s = String(val ?? '').trim();
  if (!s) return '0x0';
  return s.startsWith('0x') || s.startsWith('0X') ? s.toLowerCase() : `0x${s.toLowerCase()}`;
};

const randomMac = () =>
  Array.from({ length: 6 }, (_, i) =>
    ((i === 0 ? (Math.floor(Math.random() * 64) << 2) | 0x02 : Math.floor(Math.random() * 256)) & 0xff)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase(),
  ).join(':');

const DEFAULT_BLE_NETWORK_DEVICES = [
  { name: 'BLE-Sensor-1', mac: '11:22:33:44:55:66', rssi: -55 },
];

export const BleTabContent = ({ comp, sharedBleNetworkComp, isRunning, updateComponentAttr }) => {
  const attrs = comp.attrs || {};
  const isBleNetworkHub = String(comp.type || '').toLowerCase() === 'openhw-ble-network';
  const mode = isBleNetworkHub ? 'virtual' : normalizeBleMode(attrs);
  const sharedDevicesCount = sharedBleNetworkComp
    ? (sharedBleNetworkComp.attrs?.bleVirtualDevices === undefined
        ? DEFAULT_BLE_NETWORK_DEVICES.length
        : parseJsonArray(sharedBleNetworkComp.attrs?.bleVirtualDevices).length)
    : 0;
  const t = String(comp.type || '').toLowerCase();
  const isMicrobit = t.includes('microbit');
  const isEsp32Sc = t.includes('esp32');
  const virtualDevices = isBleNetworkHub && attrs.bleVirtualDevices === undefined
    ? DEFAULT_BLE_NETWORK_DEVICES
    : parseJsonArray(attrs.bleVirtualDevices);
  const [selectedVDevIdx, setSelectedVDevIdx] = useState(0);
  const safeVDevIdx = virtualDevices.length > 0 ? Math.min(selectedVDevIdx, virtualDevices.length - 1) : -1;
  const selectedVDev = safeVDevIdx >= 0 ? virtualDevices[safeVDevIdx] : null;
  const gattRows = isBleNetworkHub && selectedVDev
    ? (Array.isArray(selectedVDev.gattDb) ? selectedVDev.gattDb : parseJsonArray(attrs.gattDb))
    : parseJsonArray(attrs.gattDb);

  const [newName, setNewName] = useState('BLE-Sensor-1');
  const [newMac, setNewMac] = useState('11:22:33:44:55:66');
  const [newRssi, setNewRssi] = useState('-55');

  const [gattHandle, setGattHandle] = useState('0x0015');
  const [gattUuid, setGattUuid] = useState('0x2A6E');
  const [propRead, setPropRead] = useState(true);
  const [propWrite, setPropWrite] = useState(true);
  const [propNotify, setPropNotify] = useState(false);
  const [valueFmt, setValueFmt] = useState('utf8'); // 'utf8' | 'hex'
  const [gattValue, setGattValue] = useState('Hello');
  const [phoneConnected, setPhoneConnected] = useState(false);
  const [phoneDiscovered, setPhoneDiscovered] = useState([]);
  const [phoneSubscribed, setPhoneSubscribed] = useState({});
  const [phoneWriteHex, setPhoneWriteHex] = useState('4F4B');
  const [phoneLog, setPhoneLog] = useState('');
  const [webBtStatus, setWebBtStatus] = useState('');

  const setMode = (nextMode) => {
    updateComponentAttr?.(comp.id, 'ble', nextMode);
    if (isEsp32Sc) {
      updateComponentAttr?.(comp.id, 'bleForwardMode', nextMode === 'off' ? '0' : '1');
    }
    if (nextMode === 'hci' && !attrs.bleGatewayUrl) {
      updateComponentAttr?.(comp.id, 'bleGatewayUrl', 'ws://127.0.0.1:5099/api/ble-gateway');
    }
  };

  const handleAddVirtualDevice = () => {
    const next = [
      ...virtualDevices,
      {
        id: `vdev-${Date.now()}`,
        name: newName.trim() || 'OpenHW-BLE',
        mac: newMac.trim() || '11:22:33:44:55:66',
        rssi: Number(newRssi) || -55,
        gattDb: [],
      },
    ];
    updateComponentAttr?.(comp.id, 'bleVirtualDevices', JSON.stringify(next));
    setSelectedVDevIdx(next.length - 1);
  };

  const handleRemoveVirtualDevice = (idx) => {
    const next = virtualDevices.filter((_, i) => i !== idx);
    updateComponentAttr?.(comp.id, 'bleVirtualDevices', JSON.stringify(next));
    if (selectedVDevIdx >= next.length) setSelectedVDevIdx(Math.max(0, next.length - 1));
  };

  const updateGattRows = (nextRows) => {
    if (isBleNetworkHub && safeVDevIdx >= 0) {
      const nextDevs = virtualDevices.map((d, i) => (i === safeVDevIdx ? { ...d, gattDb: nextRows } : d));
      updateComponentAttr?.(comp.id, 'bleVirtualDevices', JSON.stringify(nextDevs));
      return;
    }
    updateComponentAttr?.(comp.id, 'gattDb', JSON.stringify(nextRows));
  };

  const handleAddGattRow = () => {
    const h = Number(gattHandle) || 0x0015;
    const u = Number(gattUuid) || 0x2a6e;
    const pr = (propRead ? 0x02 : 0) | (propWrite ? 0x08 : 0) | (propNotify ? 0x10 : 0);
    const hexVal = valueFmt === 'hex'
      ? (gattValue.replace(/[^0-9a-fA-F]/g, '').toUpperCase() || '00')
      : (utf8ToHex(gattValue) || '00');
    updateGattRows([
      ...gattRows,
      { handle: h, uuid: u, props: pr || 0x02, value: hexVal },
    ]);
  };

  const handleApplyPreset = (presetIdx) => {
    const p = GATT_PRESETS[Number(presetIdx)];
    if (!p) return;
    updateGattRows([
      ...gattRows,
      { handle: p.handle, uuid: p.uuid, props: p.props, value: p.value },
    ]);
  };

  const handleRemoveGattRow = (idx) => {
    updateGattRows(gattRows.filter((_, i) => i !== idx));
  };

  const handleDownloadBlePcap = () => {
    const hdr = new ArrayBuffer(24);
    const dv = new DataView(hdr);
    dv.setUint32(0, 0xa1b2c3d4, true);
    dv.setUint16(4, 2, true);
    dv.setUint16(6, 4, true);
    dv.setInt32(8, 0, true);
    dv.setUint32(12, 0, true);
    dv.setUint32(16, 65535, true);
    dv.setUint32(20, 201, true); // LINKTYPE_BLUETOOTH_HCI_H4_WITH_PHDR
    const blob = new Blob([new Uint8Array(hdr)], { type: 'application/vnd.tcpdump.pcap' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `capture-ble-${comp.id}.pcap`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1000);
  };

  const handleMirrorRealBle = async () => {
    if (typeof navigator === 'undefined' || !navigator.bluetooth?.requestDevice) {
      setWebBtStatus('Web Bluetooth unavailable in this browser');
      return;
    }
    try {
      setWebBtStatus('Requesting device…');
      const dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: ['battery_service', 'environmental_sensing'] });
      const next = [
        ...virtualDevices,
        { id: `real-${Date.now()}`, name: dev.name || 'Real-BLE', mac: 'AA:BB:CC:DD:EE:FF', rssi: -48 },
      ];
      updateComponentAttr?.(comp.id, 'bleVirtualDevices', JSON.stringify(next));
      setWebBtStatus(`Mirrored ${dev.name || dev.id}`);
    } catch (err) {
      setWebBtStatus(String(err?.message || 'Cancelled'));
    }
  };

  const handleExportBleConfig = () => {
    const cfg = {
      schema: 'openhw-ble-network-v1',
      bleAirMode: attrs.bleAirMode || 'virtual',
      bleWorkerEngine: attrs.bleWorkerEngine || 'hub',
      bleGatewayUrl: attrs.bleGatewayUrl || 'ws://127.0.0.1:5099/api/ble-gateway',
      bleVirtualDevices: virtualDevices,
      gattDb: gattRows,
    };
    const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ble-network-${comp.id}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleImportBleConfig = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const cfg = JSON.parse(String(ev.target?.result || '{}'));
        if (cfg.bleAirMode) updateComponentAttr?.(comp.id, 'bleAirMode', String(cfg.bleAirMode));
        if (cfg.bleWorkerEngine) updateComponentAttr?.(comp.id, 'bleWorkerEngine', String(cfg.bleWorkerEngine));
        if (cfg.bleGatewayUrl) updateComponentAttr?.(comp.id, 'bleGatewayUrl', String(cfg.bleGatewayUrl));
        if (Array.isArray(cfg.bleVirtualDevices)) {
          updateComponentAttr?.(comp.id, 'bleVirtualDevices', JSON.stringify(cfg.bleVirtualDevices));
        }
        if (Array.isArray(cfg.gattDb)) {
          updateComponentAttr?.(comp.id, 'gattDb', JSON.stringify(cfg.gattDb));
        }
        setPhoneLog(`Imported ${file.name}`);
      } catch (err) {
        setPhoneLog(`Import failed: ${String(err?.message || err)}`);
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  };

  const handlePhoneConnect = () => {
    if (phoneConnected) {
      setPhoneConnected(false);
      setPhoneDiscovered([]);
      setPhoneLog('Disconnected');
    } else {
      setPhoneConnected(true);
      setPhoneLog(`Connected to ${attrs.bleDeviceName || comp.id}`);
    }
  };

  const handlePhoneDiscover = () => {
    setPhoneDiscovered(gattRows);
    setPhoneLog(`Discovered ${gattRows.length} GATT char(s)`);
  };

  const handlePhoneRead = (row) => {
    setPhoneLog(`READ 0x${Number(row.handle).toString(16)} -> ${String(row.value || '')}`);
  };

  const handlePhoneWrite = (row) => {
    const clean = phoneWriteHex.replace(/[^0-9a-fA-F]/g, '').toUpperCase() || '00';
    const next = gattRows.map((r) => (Number(r.handle) === Number(row.handle) ? { ...r, value: clean } : r));
    updateComponentAttr?.(comp.id, 'gattDb', JSON.stringify(next));
    setPhoneDiscovered(next);
    setPhoneLog(`WRITE 0x${Number(row.handle).toString(16)} <- ${clean}`);
  };

  const handlePhoneSubscribe = (row) => {
    const h = Number(row.handle);
    const nextSub = !phoneSubscribed[h];
    setPhoneSubscribed((prev) => ({ ...prev, [h]: nextSub }));
    setPhoneLog(`CCCD 0x2902 (0x${(h + 1).toString(16)}) ${nextSub ? 'SUBSCRIBED' : 'UNSUBSCRIBED'}`);
  };

  const inputStyle = {
    padding: '4px 6px',
    borderRadius: '5px',
    background: 'var(--bg, #0f172a)',
    color: 'var(--text, #f8fafc)',
    border: '1px solid var(--border, #334155)',
    fontSize: '11px',
    minWidth: 0,
    width: '100%',
    boxSizing: 'border-box',
  };

  return (
    <div data-testid={`ble-panel-${comp.id}`} style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '12px' }}>
      {!isBleNetworkHub && (
      <div>
        <div style={{ color: 'var(--text3, #94a3b8)', marginBottom: '4px', fontSize: '11px' }}>
          BLE Transport {isRunning ? '(restart sim to apply)' : ''}
        </div>
        <select
          data-testid={`ble-mode-select-${comp.id}`}
          value={mode === 'virtual-worker' ? 'virtual' : mode}
          onChange={(e) => setMode(e.target.value)}
          style={{ ...inputStyle, width: '100%', padding: '6px 8px', fontSize: '12px' }}
        >
          <option value="off">Off (Zero Overhead)</option>
          <option value="virtual">On (Shared BLE Network)</option>
          <option value="hci">Host Gateway (Direct /api/ble-gateway)</option>
        </select>
      </div>
      )}

      {isBleNetworkHub && (
        <>
          <div>
            <div style={{ color: 'var(--text3, #94a3b8)', marginBottom: '4px', fontSize: '11px' }}>
              BLE Air Mode {isRunning ? '(restart sim to apply)' : ''}
            </div>
            <select
              data-testid={`ble-air-mode-${comp.id}`}
              value={attrs.bleAirMode === 'virtual-worker' ? 'virtual-worker' : 'virtual'}
              onChange={(e) => updateComponentAttr?.(comp.id, 'bleAirMode', e.target.value)}
              style={{ ...inputStyle, width: '100%', padding: '6px 8px', fontSize: '12px' }}
            >
              <option value="virtual">Simple (In-Browser Hub)</option>
              <option value="virtual-worker">Advanced (Dedicated Thread)</option>
            </select>
          </div>
          {(attrs.bleAirMode || 'virtual') === 'virtual-worker' && (
            <div>
              <div style={{ color: 'var(--text3, #94a3b8)', marginBottom: '4px', fontSize: '11px' }}>
                Dedicated Thread Engine
              </div>
              <select
                data-testid={`ble-worker-engine-${comp.id}`}
                value={attrs.bleWorkerEngine || 'hub'}
                onChange={(e) => updateComponentAttr?.(comp.id, 'bleWorkerEngine', e.target.value)}
                style={{ ...inputStyle, width: '100%', padding: '5px 8px', fontSize: '11px' }}
              >
                <option value="hub">Direct MessageChannel Hub (board ↔ ble.worker)</option>
                <option value="smp-ecdh">SMP ECDH P-256 Crypto (WebCrypto)</option>
              </select>
            </div>
          )}
        </>
      )}

      {!isBleNetworkHub && (
        <div
          data-testid={`ble-conn-status-${comp.id}`}
          style={{
            padding: '6px 8px',
            borderRadius: '6px',
            background: 'rgba(15, 23, 42, 0.55)',
            border: '1px solid var(--border, #334155)',
            fontSize: '11px',
            display: 'flex',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <span style={{ color: mode === 'virtual' || mode === 'virtual-worker' ? '#6ee7b7' : '#94a3b8' }}>
            Browser: <strong>{mode === 'virtual' || mode === 'virtual-worker' ? (sharedBleNetworkComp ? `Connected (${sharedDevicesCount} dev${sharedDevicesCount === 1 ? '' : 's'})` : 'No BLE Network') : 'Off'}</strong>
          </span>
          <span style={{ color: mode === 'hci' ? '#60a5fa' : '#94a3b8' }}>
            Host: <strong>{mode === 'hci' ? 'Gateway Active' : 'Off'}</strong>
          </span>
        </div>
      )}

      {mode === 'virtual-worker' && (
        <div>
          <div style={{ color: 'var(--text3, #94a3b8)', marginBottom: '4px', fontSize: '11px' }}>
            Dedicated Thread Engine
          </div>
          <select
            data-testid={`ble-worker-engine-${comp.id}`}
            value={attrs.bleWorkerEngine || 'hub'}
            onChange={(e) => updateComponentAttr?.(comp.id, 'bleWorkerEngine', e.target.value)}
            style={{ ...inputStyle, width: '100%', padding: '5px 8px', fontSize: '11px' }}
          >
            <option value="hub">Direct MessageChannel Hub (board ↔ ble.worker)</option>
            <option value="smp-ecdh">SMP ECDH P-256 Crypto (WebCrypto)</option>
          </select>
        </div>
      )}

      {mode !== 'off' && (
        <>
          {!isBleNetworkHub && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '11px' }}>
              <span style={{ color: 'var(--text3, #94a3b8)' }}>Device Name</span>
              <input
                data-testid={`ble-name-input-${comp.id}`}
                type="text"
                value={attrs.bleDeviceName ?? comp.id}
                onChange={(e) => updateComponentAttr?.(comp.id, 'bleDeviceName', e.target.value)}
                style={inputStyle}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '11px' }}>
              <span style={{ color: 'var(--text3, #94a3b8)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                MAC Address
                <button
                  type="button"
                  title="Generate random MAC"
                  onClick={() => updateComponentAttr?.(comp.id, 'macAddress', randomMac())}
                  style={{ background: 'transparent', border: 'none', color: '#60a5fa', cursor: 'pointer', padding: 0 }}
                >
                  <RefreshCw size={10} />
                </button>
              </span>
              <input
                data-testid={`ble-mac-input-${comp.id}`}
                type="text"
                placeholder="24:6F:28:00:00:01"
                value={attrs.macAddress ?? ''}
                onChange={(e) => updateComponentAttr?.(comp.id, 'macAddress', e.target.value)}
                style={inputStyle}
              />
            </label>
          </div>
          )}

          {mode === 'hci' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '3px', fontSize: '11px' }}>
                <span style={{ color: 'var(--text3, #94a3b8)' }}>
                  {isMicrobit ? 'Bumble Air Bridge URL' : 'BLE Gateway WS URL'}
                </span>
                <input
                  data-testid={`ble-gateway-url-${comp.id}`}
                  type="text"
                  value={isMicrobit ? (attrs.bleBridge ?? 'ws://127.0.0.1:8765') : (attrs.bleGatewayUrl ?? 'ws://127.0.0.1:5099/api/ble-gateway')}
                  onChange={(e) =>
                    updateComponentAttr?.(comp.id, isMicrobit ? 'bleBridge' : 'bleGatewayUrl', e.target.value)
                  }
                  style={inputStyle}
                />
              </label>
              <div
                data-testid={`ble-host-cli-hint-${comp.id}`}
                style={{
                  fontSize: '10px',
                  fontFamily: 'monospace',
                  padding: '5px 7px',
                  borderRadius: '5px',
                  background: 'rgba(15, 23, 42, 0.7)',
                  color: '#93c5fd',
                  wordBreak: 'break-all',
                }}
              >
                python3 virtual_ble_cli.py --name &quot;{attrs.bleDeviceName || comp.id}&quot;
              </div>
            </div>
          )}

          {isBleNetworkHub && (
            <div style={{ borderTop: '1px solid var(--border, #334155)', paddingTop: '8px' }}>
              <div style={{ color: 'var(--text3, #94a3b8)', fontSize: '11px', marginBottom: '5px', fontWeight: 600 }}>
                Virtual Nearby BLE Devices ({virtualDevices.length})
              </div>
              {virtualDevices.map((dev, idx) => (
                <div
                  key={dev.id || idx}
                  onClick={() => setSelectedVDevIdx(idx)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '4px 6px',
                    marginBottom: '4px',
                    borderRadius: '5px',
                    background: idx === safeVDevIdx ? 'rgba(37, 99, 235, 0.2)' : 'rgba(15, 23, 42, 0.5)',
                    border: idx === safeVDevIdx ? '1px solid #3b82f6' : '1px solid transparent',
                    cursor: 'pointer',
                    fontSize: '11px',
                  }}
                >
                  <span>
                    <strong>{dev.name}</strong> ({dev.mac}) {dev.rssi}dBm
                    <span style={{ color: '#93c5fd', marginLeft: '4px', fontSize: '10px' }}>
                      [{Array.isArray(dev.gattDb) ? dev.gattDb.length : 0} GATT]
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); handleRemoveVirtualDevice(idx); }}
                    style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer' }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.15fr 62px auto', gap: '4px', marginTop: '4px' }}>
                <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Name" style={inputStyle} />
                <input type="text" value={newMac} onChange={(e) => setNewMac(e.target.value)} placeholder="MAC" style={inputStyle} />
                <input type="number" value={newRssi} onChange={(e) => setNewRssi(e.target.value)} placeholder="RSSI" style={{ ...inputStyle, padding: '4px 4px' }} />
                <button
                  type="button"
                  data-testid={`ble-add-vdev-${comp.id}`}
                  onClick={handleAddVirtualDevice}
                  style={{
                    padding: '3px 6px',
                    borderRadius: '4px',
                    background: '#2563eb',
                    color: '#fff',
                    border: 'none',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  <Plus size={12} />
                </button>
              </div>
            </div>
          )}

          {/* GATT Characteristics Builder (for Virtual Peripherals in BLE Network) */}
          {isBleNetworkHub && (
          <div style={{ borderTop: '1px solid var(--border, #334155)', paddingTop: '8px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ color: 'var(--text3, #94a3b8)', fontSize: '11px', fontWeight: 600 }}>
                GATT {selectedVDev ? `(${selectedVDev.name})` : ''} ({gattRows.length})
              </span>
              <select
                data-testid={`ble-gatt-preset-${comp.id}`}
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value !== '') {
                    handleApplyPreset(e.target.value);
                    e.target.value = '';
                  }
                }}
                style={{ ...inputStyle, fontSize: '10px', padding: '2px 4px', maxWidth: '132px' }}
              >
                <option value="">+ Preset...</option>
                {GATT_PRESETS.map((p, idx) => (
                  <option key={p.uuid} value={idx}>{p.label}</option>
                ))}
              </select>
            </div>

            {gattRows.map((row, idx) => (
              <div
                key={`${row.handle}-${idx}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '4px 6px',
                  borderRadius: '5px',
                  background: 'rgba(15, 23, 42, 0.5)',
                  fontSize: '11px',
                }}
              >
                <span>
                  <strong>{formatHexId(row.handle)}</strong> / {formatHexId(row.uuid)} [{formatProps(row.props)}] = {String(row.value || '')}
                </span>
                <button
                  type="button"
                  onClick={() => handleRemoveGattRow(idx)}
                  style={{ background: 'transparent', border: 'none', color: '#f87171', cursor: 'pointer' }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}

            <div style={{ display: 'grid', gridTemplateColumns: '56px 58px 1fr', gap: '4px' }}>
              <input type="text" value={gattHandle} onChange={(e) => setGattHandle(e.target.value)} placeholder="Handle" style={inputStyle} />
              <input type="text" value={gattUuid} onChange={(e) => setGattUuid(e.target.value)} placeholder="UUID" style={inputStyle} />
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '10px', paddingLeft: '2px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '2px', cursor: 'pointer' }}>
                  <input data-testid={`ble-prop-read-${comp.id}`} type="checkbox" checked={propRead} onChange={(e) => setPropRead(e.target.checked)} />
                  R
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '2px', cursor: 'pointer' }}>
                  <input data-testid={`ble-prop-write-${comp.id}`} type="checkbox" checked={propWrite} onChange={(e) => setPropWrite(e.target.checked)} />
                  W
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '2px', cursor: 'pointer' }}>
                  <input data-testid={`ble-prop-notify-${comp.id}`} type="checkbox" checked={propNotify} onChange={(e) => setPropNotify(e.target.checked)} />
                  N
                </label>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '68px 1fr auto', gap: '4px' }}>
              <select value={valueFmt} onChange={(e) => setValueFmt(e.target.value)} style={{ ...inputStyle, fontSize: '10px' }}>
                <option value="utf8">UTF-8</option>
                <option value="hex">Hex</option>
              </select>
              <input
                data-testid={`ble-gatt-value-${comp.id}`}
                type="text"
                value={gattValue}
                onChange={(e) => setGattValue(e.target.value)}
                placeholder={valueFmt === 'hex' ? '48656C6C6F' : 'Hello'}
                style={inputStyle}
              />
              <button
                type="button"
                data-testid={`ble-add-gatt-${comp.id}`}
                onClick={handleAddGattRow}
                style={{
                  padding: '3px 6px',
                  borderRadius: '4px',
                  background: '#059669',
                  color: '#fff',
                  border: 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                <Plus size={12} />
              </button>
            </div>
          </div>
          )}

          {/* Virtual Phone / nRF-Connect Tester (BLE Network only) + BLE PCAP + Web Bluetooth */}
          <div style={{ borderTop: '1px solid var(--border, #334155)', paddingTop: '8px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {isBleNetworkHub && (
            <>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ color: 'var(--text3, #94a3b8)', fontSize: '11px', fontWeight: 600 }}>
                Virtual Phone / nRF-Connect {isRunning ? '(Live)' : '(Preview)'}
              </span>
              <div style={{ display: 'flex', gap: '4px' }}>
                <button
                  type="button"
                  data-testid={`ble-phone-connect-${comp.id}`}
                  onClick={handlePhoneConnect}
                  style={{
                    padding: '2px 7px',
                    borderRadius: '4px',
                    background: phoneConnected ? '#dc2626' : '#2563eb',
                    color: '#fff',
                    border: 'none',
                    fontSize: '10px',
                    cursor: 'pointer',
                  }}
                >
                  {phoneConnected ? 'Disconnect' : 'Connect'}
                </button>
                {phoneConnected && (
                  <button
                    type="button"
                    data-testid={`ble-phone-discover-${comp.id}`}
                    onClick={handlePhoneDiscover}
                    style={{
                      padding: '2px 7px',
                      borderRadius: '4px',
                      background: '#059669',
                      color: '#fff',
                      border: 'none',
                      fontSize: '10px',
                      cursor: 'pointer',
                    }}
                  >
                    Discover
                  </button>
                )}
              </div>
            </div>

            {phoneConnected && phoneDiscovered.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <input
                  type="text"
                  value={phoneWriteHex}
                  onChange={(e) => setPhoneWriteHex(e.target.value)}
                  placeholder="Write hex (e.g. 4F4B)"
                  style={{ ...inputStyle, fontSize: '10px' }}
                />
                {phoneDiscovered.map((row) => (
                  <div
                    key={`vp-${row.handle}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '3px 5px',
                      borderRadius: '4px',
                      background: 'rgba(15, 23, 42, 0.5)',
                      fontSize: '10px',
                      gap: '4px',
                    }}
                  >
                    <span>0x{Number(row.handle).toString(16)}</span>
                    <div style={{ display: 'flex', gap: '3px' }}>
                      <button type="button" data-testid={`ble-phone-read-${comp.id}`} onClick={() => handlePhoneRead(row)} style={{ padding: '1px 5px', borderRadius: '3px', border: '1px solid #475569', background: 'transparent', color: '#e2e8f0', cursor: 'pointer', fontSize: '9px' }}>R</button>
                      <button type="button" data-testid={`ble-phone-write-${comp.id}`} onClick={() => handlePhoneWrite(row)} style={{ padding: '1px 5px', borderRadius: '3px', border: '1px solid #475569', background: 'transparent', color: '#e2e8f0', cursor: 'pointer', fontSize: '9px' }}>W</button>
                      <button type="button" data-testid={`ble-phone-sub-${comp.id}`} onClick={() => handlePhoneSubscribe(row)} style={{ padding: '1px 5px', borderRadius: '3px', border: '1px solid #475569', background: phoneSubscribed[Number(row.handle)] ? '#2563eb' : 'transparent', color: '#e2e8f0', cursor: 'pointer', fontSize: '9px' }}>CCCD</button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {phoneLog && (
              <div data-testid={`ble-phone-log-${comp.id}`} style={{ fontSize: '10px', fontFamily: 'monospace', color: '#93c5fd' }}>
                {phoneLog}
              </div>
            )}
            </>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: isBleNetworkHub ? '1fr 1fr' : '1fr', gap: '4px' }}>
              <button
                type="button"
                data-testid={`ble-download-pcap-${comp.id}`}
                onClick={handleDownloadBlePcap}
                style={{
                  padding: '4px 6px',
                  borderRadius: '5px',
                  border: '1px solid var(--border, #334155)',
                  background: 'var(--bg, #0f172a)',
                  color: 'var(--text, #f8fafc)',
                  fontSize: '10px',
                  cursor: 'pointer',
                }}
              >
                BLE HCI .pcap
              </button>
              {isBleNetworkHub && (
              <button
                type="button"
                data-testid={`ble-mirror-webbt-${comp.id}`}
                onClick={handleMirrorRealBle}
                style={{
                  padding: '4px 6px',
                  borderRadius: '5px',
                  border: '1px solid var(--border, #334155)',
                  background: 'var(--bg, #0f172a)',
                  color: 'var(--text, #f8fafc)',
                  fontSize: '10px',
                  cursor: 'pointer',
                }}
              >
                Mirror Real BLE
              </button>
              )}
            </div>
            {webBtStatus && (
              <div style={{ fontSize: '10px', color: 'var(--text3, #94a3b8)' }}>{webBtStatus}</div>
            )}
            {isBleNetworkHub && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px', marginTop: '4px' }}>
                <button
                  type="button"
                  data-testid={`ble-export-config-${comp.id}`}
                  onClick={handleExportBleConfig}
                  style={{
                    padding: '4px 6px',
                    borderRadius: '5px',
                    border: '1px solid var(--border, #334155)',
                    background: 'var(--bg, #0f172a)',
                    color: 'var(--text, #f8fafc)',
                    fontSize: '10px',
                    cursor: 'pointer',
                  }}
                >
                  Export Config JSON
                </button>
                <label
                  style={{
                    padding: '4px 6px',
                    borderRadius: '5px',
                    border: '1px solid var(--border, #334155)',
                    background: 'var(--bg, #0f172a)',
                    color: 'var(--text, #f8fafc)',
                    fontSize: '10px',
                    cursor: 'pointer',
                    textAlign: 'center',
                  }}
                >
                  Import Config JSON
                  <input
                    data-testid={`ble-import-config-${comp.id}`}
                    type="file"
                    accept=".json,application/json"
                    onChange={handleImportBleConfig}
                    style={{ display: 'none' }}
                  />
                </label>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default BleTabContent;
