import { useCallback, useEffect, useMemo, useState } from 'react';
import { listHardwarePorts } from '../../services/simulatorService.js';
import { getToken } from '../../services/authService.js';
import { flashArduinoWebSerial } from '../../arduino/avrbroFlasher.js';

export function useHardwareFlashing({
  hardwareBoardId,
  boardComponents,
  resolveBoardHex,
  normalizeBoardKind,
  resolveBoardFqbn,
  boardFqbn,
  flashFirmware,
  pushSerialTxLine,
  pushSerialRxChunk,
  setHardwareStatus,
}) {
  const [hardwareAvailablePorts, setHardwareAvailablePorts] = useState([]);
  const [showAllHardwarePorts, setShowAllHardwarePorts] = useState(false);
  const [isLoadingHardwarePorts, setIsLoadingHardwarePorts] = useState(false);
  const [hardwareBaudRate, setHardwareBaudRate] = useState('921600');
  const [hardwareResetMethod, setHardwareResetMethod] = useState('normal');
  const [hardwarePortPath, setHardwarePortPath] = useState('');
  const [isUploadingHardware, setIsUploadingHardware] = useState(false);

  const resolvedHardwarePort = useMemo(() => {
    const manual = String(hardwarePortPath || '').trim();
    if (manual) return manual;
    return hardwareAvailablePorts[0]?.port || '';
  }, [hardwarePortPath, hardwareAvailablePorts]);

  const refreshHardwarePorts = useCallback(async () => {
    // /api/compile/ports is auth-gated (physical USB/serial). Skip silently
    // for guests — the tool only matters when an upload is attempted, and a
    // 401 here just spams the console (was: console error on every mount).
    if (!getToken()) {
      setHardwareAvailablePorts([]);
      return;
    }
    setIsLoadingHardwarePorts(true);
    try {
      const ports = await listHardwarePorts(showAllHardwarePorts);
      setHardwareAvailablePorts(ports);
      if (!String(hardwarePortPath || '').trim() && ports.length === 0) {
        setHardwareStatus('No serial ports detected. Enable Show all serial ports or connect device.');
      }
    } catch (err) {
      // 401 = session expired mid-page; stay silent, the auth guard handles it.
      if (err?.response?.status === 401 || err?.status === 401) {
        setHardwareAvailablePorts([]);
        return;
      }
      console.warn('[HardwarePorts] list failed:', err);
      setHardwareStatus(`Port scan failed: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsLoadingHardwarePorts(false);
    }
  }, [showAllHardwarePorts, hardwarePortPath, setHardwareStatus]);

  useEffect(() => {
    refreshHardwarePorts();
  }, [refreshHardwarePorts]);

  const uploadToHardware = useCallback(async (opts = {}) => {
    const { wasConnected, disconnectFn, connectFn } = opts;
    if (!hardwareBoardId) {
      alert('Please select a target board on canvas.');
      return;
    }

    const boardComp = boardComponents.find((b) => b.id === hardwareBoardId);
    if (!boardComp) {
      alert('Selected board is not available on canvas anymore.');
      return;
    }
    const kind = normalizeBoardKind(boardComp.type);
    const fqbn = typeof resolveBoardFqbn === 'function'
      ? resolveBoardFqbn(boardComp, kind)
      : (boardFqbn[kind] || boardFqbn.arduino_uno);
    
    const isArduino = fqbn.toLowerCase().includes('avr');
    const requiresWebSerial = isArduino;

    const cleanPort = String(resolvedHardwarePort || '').trim();
    if (!requiresWebSerial && !cleanPort) {
      alert('No serial port detected. Connect your board, then refresh ports or enable Show all serial ports.');
      return;
    }

    let webSerialPort = null;

    // Ensure Web Serial is authorized NOW during the click event, so auto-reconnect works later
    if ('serial' in navigator) {
      try {
        if (requiresWebSerial) {
          // Arduino Uno/Nano are flashed via the browser!
          console.trace('Requesting Web Serial port (requiresWebSerial=true)...');
          webSerialPort = await navigator.serial.requestPort();
          console.trace('Acquired Web Serial Port for flashing:', webSerialPort);
        } else if (connectFn) {
          const ports = await navigator.serial.getPorts();
          if (ports.length === 0) {
            console.trace('Requesting Web Serial port (ports.length === 0)...');
            await navigator.serial.requestPort();
          }
        }
      } catch (e) {
        console.warn('Web Serial authorization prompt skipped or cancelled:', e);
        if (requiresWebSerial) {
            alert('Web Serial port selection is required to flash Arduino natively.');
            setIsUploadingHardware(false);
            return;
        }
      }
    } else if (requiresWebSerial) {
        alert('Web Serial API is not supported in this browser. Please use Chrome or Edge to flash Arduino.');
        setIsUploadingHardware(false);
        return;
    }

    if (wasConnected && disconnectFn) {
      setHardwareStatus('Disconnecting serial monitor for upload...');
      await disconnectFn();
      // Chrome on Windows takes a surprisingly long time to fully release
      // the exclusive OS-level lock on a COM port after port.close() resolves.
      // 2 seconds is NOT enough. 4 seconds reliably lets the driver release.
      setHardwareStatus('Waiting for port to be released...');
      await new Promise(r => setTimeout(r, 4000));
    }

    setIsUploadingHardware(true);
    try {
      setHardwareStatus('Resolving HEX for selected board...');
      // Phase 4/5 FirmwareTarget adoption: prefer board.firmwareArtifacts() when
      // a non-empty hex artifact is provided; fall back to resolveBoardHex().
      let hexText = null;
      const fwProvider = typeof boardComp?.firmwareArtifacts === 'function'
        ? boardComp
        : (typeof boardComp?.logic?.firmwareArtifacts === 'function' ? boardComp.logic : null);
      if (fwProvider) {
        try {
          const artifact = fwProvider.firmwareArtifacts();
          if (artifact?.format === 'hex' && artifact.bytes instanceof Uint8Array && artifact.bytes.length > 0) {
            const decoded = new TextDecoder().decode(artifact.bytes).trim();
            if (decoded) hexText = decoded;
          }
        } catch { /* fall back to resolveBoardHex */ }
      }
      if (!hexText) {
        hexText = await resolveBoardHex(boardComp);
      }

      let flashResult = null;
      if (isArduino) {
        setHardwareStatus(`Flashing ${hardwareBoardId} via Web Serial (AVR)...`);
        
        let avrBoardName = 'uno';
        const lowerFqbn = fqbn.toLowerCase();
        if (lowerFqbn.includes('mega')) avrBoardName = 'mega';
        else if (lowerFqbn.includes('nano')) avrBoardName = 'nano';
        else if (lowerFqbn.includes('leonardo')) avrBoardName = 'leonardo';
        else if (lowerFqbn.includes('micro')) avrBoardName = 'micro';

        await flashArduinoWebSerial(webSerialPort, hexText, {
          boardName: avrBoardName,
          onProgress: (msg) => {
            setHardwareStatus(msg.trim());
            pushSerialRxChunk(msg, hardwareBoardId, 'hw');
          }
        });
        flashResult = { output: 'Flashed successfully via Web Serial' };
      } else {
        setHardwareStatus(`Flashing ${hardwareBoardId} via backend ${cleanPort}...`);
        flashResult = await flashFirmware({
          port: cleanPort,
          fqbn,
          hex: hexText,
          baudRate: Number(hardwareBaudRate),
          resetMethod: hardwareResetMethod,
        });
      }

      const portDisplay = requiresWebSerial ? 'Web Serial' : cleanPort;
      pushSerialTxLine(`Flashed ${hardwareBoardId} on ${portDisplay}`, hardwareBoardId, 'hw');
      if (flashResult?.output) {
        pushSerialRxChunk(`${flashResult.output}\n`, hardwareBoardId, 'hw');
      }
      setHardwareStatus(`Flash complete: ${hardwareBoardId} @ ${portDisplay}`);
      alert(`Code successfully uploaded to ${hardwareBoardId} on ${portDisplay}!`);
      
      // Auto-connect after successful flash
      if (connectFn) {
        setTimeout(async () => {
          try {
            await connectFn(true); // useLastPort = true
          } catch (e) {
            console.warn('[BootloaderFlash] Auto-reconnect failed', e);
          }
        }, 1200); // Give bootloader time to restart user application before reconnecting
      }
    } catch (err) {
      console.error('[BootloaderFlash] upload failed:', err);
      const backendDetails = err?.response?.data?.details || err?.response?.data?.error;
      const displayMsg = backendDetails ? `${err.message}\n\n${backendDetails}` : (err?.message || 'Unknown error');
      setHardwareStatus(`Flash failed: ${err?.message}`);
      alert(`Hardware upload failed:\n${displayMsg}`);
    } finally {
      setIsUploadingHardware(false);
    }
  }, [
    hardwareBoardId,
    resolvedHardwarePort,
    boardComponents,
    resolveBoardHex,
    normalizeBoardKind,
    resolveBoardFqbn,
    boardFqbn,
    flashFirmware,
    hardwareBaudRate,
    hardwareResetMethod,
    pushSerialTxLine,
    pushSerialRxChunk,
    setHardwareStatus,
  ]);

  return {
    hardwareAvailablePorts,
    showAllHardwarePorts,
    setShowAllHardwarePorts,
    isLoadingHardwarePorts,
    hardwareBaudRate,
    setHardwareBaudRate,
    hardwareResetMethod,
    setHardwareResetMethod,
    hardwarePortPath,
    setHardwarePortPath,
    resolvedHardwarePort,
    refreshHardwarePorts,
    uploadToHardware,
    isUploadingHardware,
  };
}
