import { useEffect, useRef } from "react";
import {
  BoardPaceTracker,
  buildSpeedDisplay,
  PACE_STALE_MS,
} from "../utils/boardSpeedDisplay.js";

/**
 * Run-timing/status effects domain, extracted verbatim from
 * SimulatorPage.jsx.
 * (boot-start tracking, run-start backdate by boot duration, 250ms
 *  elapsed ticker, hardware-status -> console mirror w/ dedup.)
 *
 * Behavior contract: identical dep arrays, identical boot backdate math,
 * identical failed/lost -> error mapping. Verify via run-timer +
 * hardware-status Playwright checks.
 *
 * Speed-panel addition (ui-owned): the 250ms ticker now fits a bounded
 * guest/wall window from the raw pace samples and publishes a board-tagged
 * display with an explicit engine tag (virtual vs real guest) plus a 3s
 * stale state. Numbers come only from window.__simPaceByBoard telemetry.
 */
export function useRunTimingEffects({
  components = [],
  isBooting,
  isRunning,
  isCompiling,
  setRunStartedAtMs,
  setRunDurationSec,
  runStartedAtMs,
  hardwareStatus,
  lastHardwareStatusRef,
  appendConsoleEntry,
  simulationSpeed,
  setMeasuredSpeed,
}) {
    const bootStartedAtRef = useRef(null);
    const paceTrackerRef = useRef(new BoardPaceTracker());
    const wasRunningRef = useRef(false);
    const stoppedAtRef = useRef(0);

    // A fresh run starts a fresh filtering window; stale rows from the
    // previous run must not bleed into its first samples. When a run stops,
    // remember the time so the readout can go stale after 3 s even if the
    // worker emits a few trailing state frames.
    useEffect(() => {
      if (isRunning && !wasRunningRef.current) {
        paceTrackerRef.current = new BoardPaceTracker();
        stoppedAtRef.current = 0;
      } else if (!isRunning && wasRunningRef.current) {
        stoppedAtRef.current = Date.now();
        paceTrackerRef.current = new BoardPaceTracker();
        setMeasuredSpeed(null);
      }
      wasRunningRef.current = !!isRunning;
    }, [isRunning]);

    // Track when boot starts
    useEffect(() => {
      if (isBooting && !isRunning) {
        if (!bootStartedAtRef.current) {
          bootStartedAtRef.current = Date.now();
        }
      }
    }, [isBooting, isRunning]);

    // Reset run start time when simulation actually starts running
    useEffect(() => {
      if (isRunning && !isCompiling && !isBooting) {
        let startTime = Date.now();
        if (bootStartedAtRef.current) {
          const bootDuration = Date.now() - bootStartedAtRef.current;
          startTime -= bootDuration;
        }
        setRunStartedAtMs(startTime);
      } else if (!isRunning) {
        bootStartedAtRef.current = null;
      }
    }, [isRunning, isCompiling, isBooting]);

    useEffect(() => {
      // Keep the measured readout alive for a few seconds after a run stops:
      // an idle-after-work guest must show the filtered run rate + a 'stale'
      // marker, never a fresh 1% burst. Note handleStop() clears
      // runStartedAtMs, so pace tracking must NOT depend on it — only the
      // elapsed-time readout does.
      if (isCompiling || isBooting) return;
      if (!isRunning && !paceTrackerRef.current.rows.size) return;

      const updateElapsed = () => {
        const now = Date.now();
        if (isRunning && runStartedAtMs) setRunDurationSec(Math.max(0, (now - runStartedAtMs) / 1000));
        try {
          const store = (typeof window !== 'undefined' && window.__simPaceByBoard) || {};
          const activeIds = Array.isArray(components) && components.length > 0
            ? new Set(components.map((c) => String(c?.id || '')).filter(Boolean))
            : null;
          if (activeIds) {
            for (const key of Object.keys(store)) {
              if (!activeIds.has(key)) delete store[key];
            }
            for (const key of paceTrackerRef.current.rows.keys()) {
              if (!activeIds.has(key)) paceTrackerRef.current.rows.delete(key);
            }
          }
          const speed = Number(simulationSpeed) > 0 ? Number(simulationSpeed) : 1;
          // The e2e harness publishes its verdict duration (wallMs) here when
          // it has one; the window then follows the actual workload instead
          // of a fixed guess. Ordinary runs fall back to a bounded window.
          const verdictMs = Number(
            (typeof window !== 'undefined' && (
              window.__openhwSpeedVerdict?.wallMs ?? window.__openhwSpeedVerdictMs
            )) || 0,
          );
          paceTrackerRef.current.sample(store, now, speed, components, verdictMs);
          if (!isRunning && stoppedAtRef.current && now - stoppedAtRef.current > PACE_STALE_MS) {
            for (const row of paceTrackerRef.current.rows.values()) row.stale = true;
          }
          const display = buildSpeedDisplay(
            paceTrackerRef.current.rows, store, now, speed, components, verdictMs,
          );
          setMeasuredSpeed(display);
          // Once every tracked row has been stale for a while, drop the
          // readout so the pill falls back to the requested speed setting.
          if (!isRunning && stoppedAtRef.current && display?.stale && now - stoppedAtRef.current > 6000) {
            paceTrackerRef.current = new BoardPaceTracker();
            setMeasuredSpeed(null);
          }
        } catch {
          try { setMeasuredSpeed(null); } catch { /* ignore */ }
        }
      };

      updateElapsed();
      const timer = setInterval(updateElapsed, 250);
      return () => clearInterval(timer);
    }, [components, isRunning, runStartedAtMs, isCompiling, isBooting, simulationSpeed]);

    useEffect(() => {
      if (!hardwareStatus) return;
      if (lastHardwareStatusRef.current === hardwareStatus) return;
      lastHardwareStatusRef.current = hardwareStatus;

      const statusLower = String(hardwareStatus).toLowerCase();
      const level =
        statusLower.includes("failed") || statusLower.includes("lost")
          ? "error"
          : "info";
      appendConsoleEntry(level, hardwareStatus, "hardware");
    }, [hardwareStatus, appendConsoleEntry]);


  return { bootStartedAtRef };
}
