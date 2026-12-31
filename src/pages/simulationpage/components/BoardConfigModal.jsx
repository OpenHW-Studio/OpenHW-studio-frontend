import React, { useEffect, useMemo, useState } from 'react';

function detectBoardFamily(type = '') {
  const t = String(type || '').toLowerCase();
  // Substring hazards: 'openhw-esp32mosaico' contains 'esp32',
  // 'openhw-esp32s31' contains 'esp32s3', 'openhw-esp32c61' contains
  // 'esp32c6'. Most specific tokens must win before the generic family.
  if (t.includes('esp32mosaico') || t.includes('mosaico')) return 'esp32mosaico';
  if (t.includes('esp32s31') || t.includes('esp32-s31')) return 'esp32s31';
  if (t.includes('esp32s3') || t.includes('esp32-s3')) return 'esp32s3';
  if (t.includes('esp32c61') || t.includes('esp32-c61')) return 'esp32c61';
  if (t.includes('esp32c3') || t.includes('esp32-c3')) return 'esp32c3';
  if (t.includes('esp32c6') || t.includes('esp32-c6')) return 'esp32c6';
  if (t.includes('esp32h2') || t.includes('esp32-h2')) return 'esp32h2';
  if (t.includes('esp32p4') || t.includes('esp32-p4')) return 'esp32p4';
  if (t.includes('esp32')) return 'esp32';
  if (t.includes('2354') || t.includes('clintech')) return 'rp2354b';
  if (t.includes('pico-2') || t.includes('pico2') || t.includes('rp2350')) return 'rp2350';
  if (t.includes('pico') || t.includes('rp2040')) return 'rp2040';
  if (t.includes('stm32f4') || t.includes('blackpill')) return 'stm32f4';
  if (t.includes('stm32')) return 'stm32f1';
  if (t.includes('mega')) return 'avr-mega';
  if (t.includes('nano')) return 'avr-nano';
  if (t.includes('uno') || t.includes('avr')) return 'avr-uno';
  return 'generic';
}

function defaultOptionsForFamily(family, attrs = {}) {
  const usbCdc = String(attrs?.usbCdc || '').toLowerCase();
  const isUsbCdc = usbCdc === '1' || usbCdc === 'true' || usbCdc === 'on';
  if (family.startsWith('esp32')) {
    // Per-family defaults follow CHIP_CONFIG in esp32sc-runner.ts and the
    // esp32sim board presets (s31Board:'mosaico', p4Board:'rev3').
    const s31Mosaico = family === 'esp32mosaico'
      || (family === 'esp32s31' && String(attrs?.s31Board || '').trim() === 'mosaico');
    let cpuFreq = '240MHz';
    if (family === 'esp32c3' || family === 'esp32c6' || family === 'esp32c61') cpuFreq = '160MHz';
    else if (family === 'esp32h2') cpuFreq = '96MHz';
    else if (family === 'esp32s31' || family === 'esp32mosaico') cpuFreq = '320MHz';
    else if (family === 'esp32p4') cpuFreq = '360MHz';
    let flashSize = '4MB';
    let psram = 'disabled';
    if (s31Mosaico) {
      flashSize = '16MB';
      psram = 'enabled';
    } else if (family === 'esp32s31' || family === 'esp32p4') {
      flashSize = '2MB';
    }
    return {
      partitionScheme: 'huge_app',
      flashSize,
      cpuFreq,
      flashFreq: '80MHz',
      flashMode: 'DIO',
      psram,
      debugLevel: 'none',
      eventsCore: '1',
      arduinoCore: '1',
      eraseFlash: false,
      // Direct-attrs mirror for reopening the modal:
      // s31Board ('mosaico' | '') and p4Board ('rev3' | '').
      s31Preset: s31Mosaico ? 'mosaico' : 'bare',
      p4Rev: String(attrs?.p4Board || '').trim() === 'rev3' ? 'rev3' : 'rev0',
    };
  }
  if (family === 'rp2040' || family === 'rp2350' || family === 'rp2354b') {
    const sbRaw = String(attrs?.secureBoot || '').toLowerCase();
    return {
      flashFs: 'none',
      cpuFreq: family === 'rp2040' ? '133MHz' : '150MHz',
      usbSerial: isUsbCdc ? 'usb' : 'uart0',
      // Pico-engine board attrs (direct attrs written on Apply, same
      // pattern as usbCdc): QSPI PSRAM MB (RP2354B UI only) and the
      // RP2350-family secure-boot gate. Both default off/none.
      psram: String(attrs?.psram || '0'),
      secureBoot: sbRaw === '1' || sbRaw === 'true' || sbRaw === 'on' || sbRaw === 'yes' ? 'true' : 'false',
      secureBootOtpPubkeyHash: String(attrs?.secureBootOtpPubkeyHash || ''),
      eraseFlash: false,
    };
  }
  if (family.startsWith('stm32')) {
    return {
      optimize: 'Os',
      usbSupport: 'none',
      eraseFlash: false,
    };
  }
  return {
    eraseFlash: false,
  };
}

function parseJsonAttr(val, fallback) {
  if (!val) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(String(val));
  } catch {
    return fallback;
  }
}

function formatBytes(n) {
  const bytes = Number(n) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BoardConfigModal({
  comp,
  isRunning,
  onClose,
  updateComponentAttr,
  applyUploadedFirmwareToBoard,
  toggleBoardFirmwareSource,
  handleDownloadFirmware,
  lastCompiledResult,
}) {
  const family = useMemo(() => detectBoardFamily(comp?.type), [comp?.type]);
  const isEsp32 = family.startsWith('esp32');
  const isDualCoreEsp = family === 'esp32' || family === 'esp32s3'
    || family === 'esp32s31' || family === 'esp32mosaico';
  const isMosaicoMcu = family === 'esp32s31' || family === 'esp32mosaico';
  const hasEspPsram = family !== 'esp32c61' && family !== 'esp32h2' && family !== 'esp32p4';
  const isPico = family === 'rp2040' || family === 'rp2350' || family === 'rp2354b';
  const isStm32 = family.startsWith('stm32');

  const [activeTab, setActiveTab] = useState('options');
  const [options, setOptions] = useState(() => ({
    ...defaultOptionsForFamily(family, comp?.attrs),
    ...parseJsonAttr(comp?.attrs?.boardOptions, {}),
  }));
  const [fsFiles, setFsFiles] = useState(() => {
    const parsed = parseJsonAttr(comp?.attrs?.fsFiles, []);
    return Array.isArray(parsed) ? parsed : [];
  });
  const [fwMessage, setFwMessage] = useState('');
  const [registryFirmware, setRegistryFirmware] = useState([]);
  const [selectedPrebuiltFw, setSelectedPrebuiltFw] = useState(() => String(comp?.attrs?.firmware || ''));

  useEffect(() => {
    setOptions({
      ...defaultOptionsForFamily(family, comp?.attrs),
      ...parseJsonAttr(comp?.attrs?.boardOptions, {}),
    });
    const parsed = parseJsonAttr(comp?.attrs?.fsFiles, []);
    setFsFiles(Array.isArray(parsed) ? parsed : []);
    setSelectedPrebuiltFw(String(comp?.attrs?.firmware || ''));
  }, [comp?.id, family]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/firmware')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        const list = Array.isArray(data?.firmware) ? data.firmware : [];
        const boardType = String(comp?.type || '').toLowerCase();
        setRegistryFirmware(list.filter((entry) => String(entry?.boardType || '').toLowerCase() === boardType));
      })
      .catch(() => {
        if (!cancelled) setRegistryFirmware([]);
      });
    return () => { cancelled = true; };
  }, [comp?.type]);

  if (!comp) return null;

  const setOpt = (key, val) => setOptions((prev) => ({ ...prev, [key]: val }));

  const handleApply = () => {
    updateComponentAttr?.(comp.id, 'boardOptions', JSON.stringify(options));
    updateComponentAttr?.(comp.id, 'eraseFlashOnRun', options.eraseFlash ? 'true' : 'false');
    if (isMosaicoMcu) {
      // Direct attr the esp32sc runner reads for the ESP-Mosaico preset
      // (mosaico preset by TYPE stays default for openhw-esp32mosaico;
      // the bare S31 board opts in through s31Board:'mosaico').
      const mosaico = family === 'esp32mosaico' || options.s31Preset === 'mosaico';
      updateComponentAttr?.(comp.id, 's31Board', mosaico ? 'mosaico' : '');
    }
    if (family === 'esp32p4') {
      // P4 rev >= 3 model + rev300 ECO5 ROM opt-in (default rev < 3).
      updateComponentAttr?.(comp.id, 'p4Board', options.p4Rev === 'rev3' ? 'rev3' : '');
    }
    if (isPico) {
      updateComponentAttr?.(comp.id, 'usbCdc', options.usbSerial === 'usb' ? 'true' : 'false');
      // RP2354B QSPI PSRAM (MB) + RP2350-family secure boot: direct board
      // attrs the pico runner applies at engine init
      // (_picoemu_psram_set_size / _picoemu_set_secure_boot). The
      // boardOptions JSON above mirrors them for reopening this modal;
      // the OTP hash is cleared whenever secure boot is off so a stale
      // hash can never silently re-enable the gate on the next run.
      if (family === 'rp2354b') {
        updateComponentAttr?.(comp.id, 'psram', String(options.psram || '0'));
      }
      if (family === 'rp2350' || family === 'rp2354b') {
        const sbOn = options.secureBoot === 'true';
        updateComponentAttr?.(comp.id, 'secureBoot', sbOn ? 'true' : 'false');
        updateComponentAttr?.(comp.id, 'secureBootOtpPubkeyHash', sbOn ? String(options.secureBootOtpPubkeyHash || '').trim() : '');
      }
    }
    updateComponentAttr?.(comp.id, 'fsFiles', JSON.stringify(fsFiles));
    updateComponentAttr?.(comp.id, 'firmware', selectedPrebuiltFw.trim());
    onClose?.();
  };

  const handleUploadFsFiles = async (e) => {
    const list = Array.from(e.target.files || []);
    if (!list.length) return;
    const loaded = await Promise.all(
      list.map(
        (file) =>
          new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => {
              const bytes = new Uint8Array(reader.result || new ArrayBuffer(0));
              let binary = '';
              for (let i = 0; i < bytes.length; i += 0x8000) {
                binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
              }
              resolve({
                name: file.name.replace(/^\/+/, ''),
                size: bytes.length,
                base64: btoa(binary),
              });
            };
            reader.readAsArrayBuffer(file);
          }),
      ),
    );
    setFsFiles((prev) => {
      const byName = new Map(prev.map((f) => [f.name, f]));
      for (const f of loaded) byName.set(f.name, f);
      return [...byName.values()];
    });
    e.target.value = '';
  };

  const handleFirmwareFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      if (applyUploadedFirmwareToBoard) {
        await applyUploadedFirmwareToBoard(comp.id, file);
        setFwMessage(`Loaded ${file.name} (${formatBytes(file.size)})`);
      } else {
        setFwMessage('Firmware upload handler unavailable.');
      }
    } catch (err) {
      setFwMessage(`Failed to load firmware: ${err?.message || err}`);
    }
    e.target.value = '';
  };

  const handleClearFirmware = () => {
    if (toggleBoardFirmwareSource) {
      toggleBoardFirmwareSource(comp.id, false);
    } else {
      updateComponentAttr?.(comp.id, 'useUploadedFirmware', false);
    }
    setFwMessage('Switched back to sketch editor source.');
  };

  const triggerDownloadBytes = (bytes, fileName, mime = 'application/octet-stream') => {
    const blob = new Blob([bytes], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const base64ToBytes = (b64) => {
    const clean = String(b64 || '').replace(/^(UF2BASE64:|ELFBASE64:|BINBASE64:)/, '');
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  };

  const handleDownloadFsFile = (f) => {
    try {
      triggerDownloadBytes(base64ToBytes(f.base64), f.name);
    } catch { /* ignore */ }
  };

  const handleExportFsBundle = () => {
    const json = JSON.stringify(fsFiles, null, 2);
    triggerDownloadBytes(new TextEncoder().encode(json), `${comp.id}-filesystem.json`, 'application/json');
  };

  const handleDownloadArtifact = (kind) => {
    const artifacts = lastCompiledResult?.artifacts || {};
    const entry = artifacts[kind];
    if (entry?.data) {
      const bytes = entry.encoding === 'base64' ? base64ToBytes(entry.data) : new TextEncoder().encode(String(entry.data));
      triggerDownloadBytes(bytes, entry.fileName || `${comp.id}.${kind}`);
      return;
    }
    if (kind === 'elf' && lastCompiledResult?.elf) {
      triggerDownloadBytes(base64ToBytes(lastCompiledResult.elf), `${comp.id}.elf`);
      return;
    }
    if (handleDownloadFirmware) {
      handleDownloadFirmware(comp.id);
    }
  };

  const sbHashTrimmed = String(options.secureBootOtpPubkeyHash || '').trim();
  const sbHashInvalid = !!sbHashTrimmed && !/^[0-9a-fA-F]{64}$/.test(sbHashTrimmed);
  const useUploadedFw = !!comp?.attrs?.useUploadedFirmware;
  const uploadedFwName = String(comp?.attrs?.firmwareArtifactName || '');
  const totalFsBytes = fsFiles.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
  const compiledArtifacts = lastCompiledResult?.artifacts || {};

  const selectStyle = {
    width: '100%',
    background: 'var(--bg)',
    color: 'var(--text)',
    border: '1px solid var(--border)',
    borderRadius: '6px',
    padding: '7px 10px',
    fontSize: '12px',
    boxSizing: 'border-box',
  };
  const labelStyle = {
    fontSize: '12px',
    color: 'var(--text2)',
    fontWeight: 500,
  };
  const sectionHeaderStyle = {
    fontSize: '10px',
    fontWeight: 700,
    letterSpacing: '0.08em',
    color: 'var(--text3)',
    textTransform: 'uppercase',
    borderBottom: '1px solid var(--border)',
    paddingBottom: '6px',
    marginTop: '14px',
    marginBottom: '10px',
  };
  const rowStyle = {
    display: 'grid',
    gridTemplateColumns: '150px 1fr',
    alignItems: 'center',
    gap: '12px',
    marginBottom: '10px',
  };

  return (
    <div
      data-testid="board-config-modal"
      data-no-canvas-scroll="true"
      onClick={onClose}
      onMouseDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0, 0, 0, 0.5)',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 9999,
        padding: '16px',
        boxSizing: 'border-box',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '540px',
          maxWidth: 'calc(100vw - 32px)',
          maxHeight: 'min(640px, calc(100vh - 48px))',
          background: 'var(--bg2)',
          border: '1px solid var(--border)',
          borderRadius: '10px',
          boxShadow: '0 12px 32px rgba(0, 0, 0, 0.35)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxSizing: 'border-box',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          color: 'var(--text)',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            background: 'var(--bg2)',
            borderBottom: '1px solid var(--border)',
            flexShrink: 0,
          }}
        >
          <div>
            <div style={{ fontSize: '12px', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text)' }}>
              Board Configuration
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text3)', marginTop: '2px' }}>
              {comp.label || comp.type} · id {comp.id}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{
              background: 'transparent',
              border: '1px solid transparent',
              color: 'var(--text3)',
              borderRadius: '6px',
              width: '26px',
              height: '26px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '14px',
              cursor: 'pointer',
            }}
          >
            ✕
          </button>
        </div>

        {/* Three-Column Tabs (matching NetworkPanel) */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr 1fr',
            background: 'var(--bg)',
            borderBottom: '1px solid var(--border)',
            flexShrink: 0,
          }}
        >
          {[
            ['options', 'Board Options'],
            ['fs', `Filesystem (${fsFiles.length})`],
            ['firmware', 'Firmware'],
          ].map(([id, label]) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                data-testid={`board-config-tab-${id}`}
                onClick={() => setActiveTab(id)}
                style={{
                  padding: '9px 10px',
                  border: 'none',
                  borderBottom: active ? '2px solid var(--accent, #3b82f6)' : '2px solid transparent',
                  background: active ? 'var(--card)' : 'transparent',
                  color: active ? 'var(--text)' : 'var(--text2)',
                  fontWeight: 700,
                  fontSize: '12px',
                  cursor: 'pointer',
                }}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            overscrollBehavior: 'contain',
            padding: '14px 16px',
            boxSizing: 'border-box',
          }}
        >
          {activeTab === 'options' && (
            <div>
              {isEsp32 && (
                <>
                  <div style={{ ...sectionHeaderStyle, marginTop: 0 }}>Memory</div>
                  {isMosaicoMcu && family === 'esp32s31' && (
                    <div style={rowStyle}>
                      <span style={labelStyle}>Board Preset</span>
                      <select
                        style={selectStyle}
                        value={options.s31Preset || 'bare'}
                        onChange={(e) => {
                          const v = e.target.value;
                          setOptions((prev) => ({
                            ...prev,
                            s31Preset: v,
                            flashSize: v === 'mosaico' ? '16MB' : '2MB',
                            psram: v === 'mosaico' ? 'enabled' : 'disabled',
                          }));
                        }}
                      >
                        <option value="bare">Bare ESP32-S31 module (2MB flash)</option>
                        <option value="mosaico">ESP-Mosaico (16MB flash + 16MB PSRAM)</option>
                      </select>
                    </div>
                  )}
                  {family === 'esp32mosaico' && (
                    <div style={rowStyle}>
                      <span style={labelStyle}>Board Preset</span>
                      <span style={{ ...labelStyle, color: 'var(--text)' }}>
                        ESP-Mosaico (16MB flash + 16MB PSRAM)
                      </span>
                    </div>
                  )}
                  {family === 'esp32p4' && (
                    <div style={rowStyle}>
                      <span style={labelStyle}>Board Revision</span>
                      <select style={selectStyle} value={options.p4Rev || 'rev0'} onChange={(e) => setOpt('p4Rev', e.target.value)}>
                        <option value="rev0">rev &lt; 3 (ECO0 mask ROM, default)</option>
                        <option value="rev3">rev &ge; 3 (ECO5 rev300 ROM)</option>
                      </select>
                    </div>
                  )}
                  <div style={rowStyle}>
                    <span style={labelStyle}>Partition Scheme</span>
                    <select style={selectStyle} value={options.partitionScheme} onChange={(e) => setOpt('partitionScheme', e.target.value)}>
                      <option value="default">Default 4MB with spiffs (1.2MB APP / 1.5MB SPIFFS)</option>
                      <option value="huge_app">Huge APP (3MB No OTA / 1MB SPIFFS)</option>
                      <option value="min_spiffs">Minimal SPIFFS (1.9MB APP / 190KB SPIFFS)</option>
                      <option value="no_ota">No OTA (2MB APP / 2MB SPIFFS)</option>
                    </select>
                  </div>
                  <div style={rowStyle}>
                    <span style={labelStyle}>Flash Size</span>
                    <select style={selectStyle} value={options.flashSize} onChange={(e) => setOpt('flashSize', e.target.value)}>
                      <option value="2MB">2MB (16Mb)</option>
                      <option value="4MB">4MB (32Mb)</option>
                      <option value="8MB">8MB (64Mb)</option>
                      <option value="16MB">16MB (128Mb)</option>
                    </select>
                  </div>

                  <div style={sectionHeaderStyle}>Speed</div>
                  <div style={rowStyle}>
                    <span style={labelStyle}>CPU Frequency</span>
                    <select style={selectStyle} value={options.cpuFreq} onChange={(e) => setOpt('cpuFreq', e.target.value)}>
                      {(family === 'esp32c3' || family === 'esp32c6' || family === 'esp32c61') ? (
                        <>
                          <option value="160MHz">160MHz (Default)</option>
                          <option value="80MHz">80MHz</option>
                        </>
                      ) : family === 'esp32h2' ? (
                        <option value="96MHz">96MHz (H2 Default)</option>
                      ) : family === 'esp32s31' || family === 'esp32mosaico' ? (
                        <option value="320MHz">320MHz (S31)</option>
                      ) : family === 'esp32p4' ? (
                        <option value="360MHz">360MHz (P4)</option>
                      ) : (
                        <>
                          <option value="240MHz">240MHz (WiFi/BT)</option>
                          <option value="160MHz">160MHz (WiFi/BT)</option>
                          <option value="80MHz">80MHz (WiFi/BT)</option>
                        </>
                      )}
                    </select>
                  </div>
                  <div style={rowStyle}>
                    <span style={labelStyle}>Flash Frequency</span>
                    <select style={selectStyle} value={options.flashFreq} onChange={(e) => setOpt('flashFreq', e.target.value)}>
                      <option value="80MHz">80MHz</option>
                      <option value="40MHz">40MHz</option>
                    </select>
                  </div>

                  <div style={sectionHeaderStyle}>Flash</div>
                  <div style={rowStyle}>
                    <span style={labelStyle}>Flash Mode</span>
                    <select style={selectStyle} value={options.flashMode} onChange={(e) => setOpt('flashMode', e.target.value)}>
                      <option value="DIO">DIO</option>
                      <option value="QIO">QIO</option>
                      <option value="DOUT">DOUT</option>
                      <option value="QOUT">QOUT</option>
                    </select>
                  </div>

                  {hasEspPsram && (
                    <>
                      <div style={sectionHeaderStyle}>PSRAM</div>
                      <div style={rowStyle}>
                        <span style={labelStyle}>External PSRAM</span>
                        <select style={selectStyle} value={options.psram} onChange={(e) => setOpt('psram', e.target.value)}>
                          <option value="disabled">Disabled</option>
                          <option value="enabled">
                            {isMosaicoMcu ? 'Enabled (16MB in-package, mosaico preset)' : 'Enabled (QSPI)'}
                          </option>
                          {family === 'esp32s3' && <option value="opi">OPI PSRAM</option>}
                        </select>
                      </div>
                    </>
                  )}

                  <div style={sectionHeaderStyle}>Debug</div>
                  <div style={rowStyle}>
                    <span style={labelStyle}>Core Debug Level</span>
                    <select style={selectStyle} value={options.debugLevel} onChange={(e) => setOpt('debugLevel', e.target.value)}>
                      <option value="none">None</option>
                      <option value="error">Error</option>
                      <option value="warn">Warn</option>
                      <option value="info">Info</option>
                      <option value="debug">Debug</option>
                      <option value="verbose">Verbose</option>
                    </select>
                  </div>

                  {isDualCoreEsp && (
                    <>
                      <div style={sectionHeaderStyle}>Concurrency</div>
                      <div style={rowStyle}>
                        <span style={labelStyle}>Events Run On</span>
                        <select style={selectStyle} value={options.eventsCore} onChange={(e) => setOpt('eventsCore', e.target.value)}>
                          <option value="1">Core 1</option>
                          <option value="0">Core 0</option>
                        </select>
                      </div>
                      <div style={rowStyle}>
                        <span style={labelStyle}>Arduino Runs On</span>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                          <select style={selectStyle} value={options.arduinoCore} onChange={(e) => setOpt('arduinoCore', e.target.value)}>
                            <option value="1">Core 1</option>
                            <option value="0">Core 0</option>
                          </select>
                          {options.eventsCore === options.arduinoCore && (
                            <span style={{ fontSize: '10px', fontWeight: 700, color: '#d97706' }}>
                              BOTH ON SAME CORE
                            </span>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}

              {isPico && (
                <>
                  <div style={{ ...sectionHeaderStyle, marginTop: 0 }}>Memory &amp; Speed</div>
                  <div style={rowStyle}>
                    <span style={labelStyle}>Flash / LittleFS</span>
                    <select style={selectStyle} value={options.flashFs} onChange={(e) => setOpt('flashFs', e.target.value)}>
                      <option value="none">No FS (Full Flash)</option>
                      <option value="64KB">64KB LittleFS</option>
                      <option value="256KB">256KB LittleFS</option>
                      <option value="512KB">512KB LittleFS</option>
                      <option value="1MB">1MB LittleFS</option>
                    </select>
                  </div>
                  <div style={rowStyle}>
                    <span style={labelStyle}>CPU Frequency</span>
                    <select style={selectStyle} value={options.cpuFreq} onChange={(e) => setOpt('cpuFreq', e.target.value)}>
                      {(family === 'rp2350' || family === 'rp2354b') ? (
                        <>
                          <option value="150MHz">150MHz (Default)</option>
                          <option value="200MHz">200MHz</option>
                        </>
                      ) : (
                        <>
                          <option value="133MHz">133MHz (Default)</option>
                          <option value="200MHz">200MHz (Overclock)</option>
                        </>
                      )}
                    </select>
                  </div>
                  <div style={rowStyle}>
                    <span style={labelStyle}>Serial Route</span>
                    <select style={selectStyle} value={options.usbSerial} onChange={(e) => setOpt('usbSerial', e.target.value)}>
                      <option value="uart0">UART0 (GP0/GP1 Monitor)</option>
                      <option value="usb">USB CDC (SerialUSB)</option>
                    </select>
                  </div>
                  {family === 'rp2354b' && (
                    <div style={rowStyle}>
                      <span style={labelStyle}>QSPI PSRAM</span>
                      <select style={selectStyle} value={options.psram} onChange={(e) => setOpt('psram', e.target.value)}>
                        <option value="0">None</option>
                        <option value="2">2 MB (APS6404L class)</option>
                        <option value="4">4 MB</option>
                        <option value="8">8 MB</option>
                        <option value="16">16 MB</option>
                      </select>
                    </div>
                  )}
                  {(family === 'rp2350' || family === 'rp2354b') && (
                    <>
                      <div style={rowStyle}>
                        <span style={labelStyle}>Secure Boot</span>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: 'var(--text3)', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={options.secureBoot === 'true'}
                            onChange={(e) => setOpt('secureBoot', e.target.checked ? 'true' : 'false')}
                          />
                          <span>Verify signed firmware (picobin HASH_DEF / SIGNATURE)</span>
                        </label>
                      </div>
                      {options.secureBoot === 'true' && (
                        <div style={rowStyle}>
                          <span style={labelStyle}>OTP Pubkey Hash</span>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                            <input
                              style={selectStyle}
                              type="text"
                              placeholder="Optional: 64 hex chars"
                              value={options.secureBootOtpPubkeyHash || ''}
                              onChange={(e) => setOpt('secureBootOtpPubkeyHash', e.target.value)}
                            />
                            <span style={{ fontSize: '10px', color: sbHashInvalid ? '#d97706' : 'var(--text3)' }}>
                              {sbHashInvalid
                                ? 'Needs 64 hex chars — will be ignored'
                                : 'Leave empty to verify signatures without OTP binding (unsigned images then still boot)'}
                            </span>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}

              {isStm32 && (
                <>
                  <div style={{ ...sectionHeaderStyle, marginTop: 0 }}>Build</div>
                  <div style={rowStyle}>
                    <span style={labelStyle}>Optimize</span>
                    <select style={selectStyle} value={options.optimize} onChange={(e) => setOpt('optimize', e.target.value)}>
                      <option value="Os">Smallest (-Os)</option>
                      <option value="O2">Fast (-O2)</option>
                    </select>
                  </div>
                  <div style={rowStyle}>
                    <span style={labelStyle}>USB Support</span>
                    <select style={selectStyle} value={options.usbSupport} onChange={(e) => setOpt('usbSupport', e.target.value)}>
                      <option value="none">None (USART1)</option>
                      <option value="cdc">CDC (Generic Serial)</option>
                    </select>
                  </div>
                </>
              )}

              <div style={sectionHeaderStyle}>Tools</div>
              <div style={rowStyle}>
                <span style={labelStyle}>Erase Flash on Upload</span>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: 'var(--text3)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={!!options.eraseFlash}
                    onChange={(e) => setOpt('eraseFlash', e.target.checked)}
                  />
                  <span>Zero NVS / LittleFS / EEPROM before next run</span>
                </label>
              </div>
              {isRunning && (
                <div style={{ fontSize: '11px', color: '#d97706', marginTop: '8px' }}>
                  Note: Changes apply on the next compile/run.
                </div>
              )}
            </div>
          )}

          {activeTab === 'fs' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '12px', color: 'var(--text2)' }}>
                  Files stored in board flash ({formatBytes(totalFsBytes)} total)
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  {fsFiles.length > 0 && (
                    <button
                      type="button"
                      onClick={handleExportFsBundle}
                      style={{
                        padding: '6px 10px',
                        borderRadius: '6px',
                        background: 'var(--bg)',
                        border: '1px solid var(--border)',
                        color: 'var(--text2)',
                        fontSize: '12px',
                        cursor: 'pointer',
                      }}
                    >
                      Download Bundle
                    </button>
                  )}
                  <label
                    style={{
                      padding: '6px 12px',
                      borderRadius: '6px',
                      background: 'var(--accent, #3b82f6)',
                      color: '#fff',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    + Add Files / FS Image
                    <input type="file" multiple style={{ display: 'none' }} onChange={handleUploadFsFiles} />
                  </label>
                </div>
              </div>
              {fsFiles.length === 0 ? (
                <div
                  style={{
                    fontSize: '12px',
                    color: 'var(--text3)',
                    border: '1px dashed var(--border)',
                    borderRadius: '8px',
                    padding: '24px 16px',
                    textAlign: 'center',
                  }}
                >
                  No filesystem files added yet. Upload files (e.g. <code>config.json</code>, <code>index.html</code>) or a <code>.bin</code> LittleFS/SPIFFS image.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {fsFiles.map((f) => (
                    <div
                      key={f.name}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '8px 12px',
                        borderRadius: '6px',
                        background: 'var(--bg)',
                        border: '1px solid var(--border)',
                        fontSize: '12px',
                      }}
                    >
                      <span style={{ fontFamily: 'monospace', color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {f.name}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexShrink: 0 }}>
                        <span style={{ color: 'var(--text3)' }}>{formatBytes(f.size)}</span>
                        <button
                          type="button"
                          onClick={() => handleDownloadFsFile(f)}
                          style={{ background: 'transparent', border: 'none', color: 'var(--accent, #3b82f6)', fontSize: '12px', cursor: 'pointer' }}
                        >
                          Download
                        </button>
                        <button
                          type="button"
                          onClick={() => setFsFiles((prev) => prev.filter((x) => x.name !== f.name))}
                          style={{ background: 'transparent', border: 'none', color: '#ef4444', fontSize: '12px', cursor: 'pointer' }}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'firmware' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {registryFirmware.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label htmlFor="board-prebuilt-fw-select" style={labelStyle}>
                    Prebuilt Firmware Image
                  </label>
                  <select
                    id="board-prebuilt-fw-select"
                    data-testid="board-firmware-select"
                    value={selectedPrebuiltFw}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedPrebuiltFw(val);
                      updateComponentAttr?.(comp.id, 'firmware', val);
                    }}
                    style={selectStyle}
                  >
                    <option value="">Default (Board Built-in / Sketch)</option>
                    {registryFirmware.map((entry) => (
                      <option key={entry.id} value={entry.url}>
                        {entry.name} ({formatBytes(entry.sizeBytes)})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div style={{ fontSize: '12px', color: 'var(--text2)', lineHeight: 1.5 }}>
                Upload a self-compiled firmware image (<code>.bin</code>, <code>.hex</code>, <code>.uf2</code>, or <code>.elf</code>) to run directly on <strong>{comp.id}</strong>, or download compiled artifacts directly.
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <label
                  style={{
                    padding: '7px 14px',
                    borderRadius: '6px',
                    background: 'var(--accent, #3b82f6)',
                    color: '#fff',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Upload Custom Firmware
                  <input type="file" accept=".bin,.hex,.uf2,.elf" style={{ display: 'none' }} onChange={handleFirmwareFileChange} />
                </label>
                {handleDownloadFirmware && (
                  <button
                    type="button"
                    onClick={() => handleDownloadFirmware(comp.id)}
                    style={{
                      padding: '7px 12px',
                      borderRadius: '6px',
                      background: 'var(--bg)',
                      border: '1px solid var(--border)',
                      color: 'var(--text2)',
                      fontSize: '12px',
                      cursor: 'pointer',
                    }}
                  >
                    Download Compiled Firmware
                  </button>
                )}
              </div>

              {(compiledArtifacts.bin || compiledArtifacts.hex || compiledArtifacts.uf2 || compiledArtifacts.elf || lastCompiledResult?.elf) && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '11px', color: 'var(--text3)', marginRight: '4px' }}>Artifacts:</span>
                  {['bin', 'hex', 'uf2', 'elf'].filter((k) => compiledArtifacts[k] || (k === 'elf' && lastCompiledResult?.elf)).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => handleDownloadArtifact(kind)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: '5px',
                        background: 'var(--bg)',
                        border: '1px solid var(--border)',
                        color: 'var(--text)',
                        fontSize: '11px',
                        fontFamily: 'monospace',
                        cursor: 'pointer',
                      }}
                    >
                      .{kind === 'bin' && isEsp32 ? 'merged.bin' : kind}
                    </button>
                  ))}
                </div>
              )}

              {useUploadedFw && uploadedFwName ? (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '10px 12px',
                    borderRadius: '6px',
                    background: 'var(--bg)',
                    border: '1px solid var(--accent, #3b82f6)',
                    fontSize: '12px',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, color: 'var(--text)' }}>Active: {uploadedFwName}</div>
                    <div style={{ fontSize: '11px', color: 'var(--text3)' }}>Overrides sketch compilation on Run</div>
                  </div>
                  <button
                    type="button"
                    onClick={handleClearFirmware}
                    style={{ background: 'transparent', border: 'none', color: '#ef4444', fontWeight: 600, fontSize: '12px', cursor: 'pointer' }}
                  >
                    Use Sketch Source
                  </button>
                </div>
              ) : (
                <div
                  style={{
                    fontSize: '12px',
                    color: 'var(--text3)',
                    padding: '10px 12px',
                    borderRadius: '6px',
                    background: 'var(--bg)',
                    border: '1px solid var(--border)',
                  }}
                >
                  Mode: Compiling from sketch source (no custom firmware override active).
                </div>
              )}
              {fwMessage && (
                <div style={{ fontSize: '12px', color: 'var(--accent, #22c55e)' }}>{fwMessage}</div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: '8px',
            padding: '10px 16px',
            background: 'var(--bg2)',
            borderTop: '1px solid var(--border)',
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: '6px 14px',
              borderRadius: '6px',
              background: 'var(--bg)',
              border: '1px solid var(--border)',
              color: 'var(--text2)',
              fontSize: '12px',
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="board-config-apply"
            onClick={handleApply}
            style={{
              padding: '6px 16px',
              borderRadius: '6px',
              background: 'var(--accent, #3b82f6)',
              border: '1px solid var(--accent, #3b82f6)',
              color: '#fff',
              fontSize: '12px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}
