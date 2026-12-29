import { useCallback, useEffect, useRef } from "react";
import { endLiveSimulationSession } from "../../../services/simulatorService";
import { normalizeProjectFiles } from "../../../utils/projectCompilerUtils";
import {
  normalizeImportedCircuitData,
  normalizeOpenCodeTabs,
} from "../projectUtils";
import { syncWireIds } from "../utils/powerRails";

/**
 * Live-meeting collaboration domain.
 * Handles snapshot build/apply (including simulationState), echo-loop
 * prevention, Play/Stop simulation_control broadcasting, and edit-access
 * handshake.
 */
export function useLiveMeeting({
  currentProjectName,
  board,
  components,
  wires,
  code,
  projectFiles,
  openCodeTabs,
  activeCodeFileId,
  renameCodeFile,
  setBoard,
  setCode,
  setComponents,
  setWires,
  setProjectFiles,
  setOpenCodeTabs,
  setActiveCodeFileId,
  setCurrentProjectName,
  setCurrentProjectId,
  currentProjectIdRef,
  setHistory,
  lastCompiledRef,
  lastLiveSyncPayloadRef,
  liveApplyingRemoteRef,
  liveSyncTimerRef,
  liveMeetingMode,
  liveSessionCode,
  liveMeetingEnded,
  setLiveMeetingEnded,
  isLiveTeacher,
  liveGrantedEditorIds,
  currentLiveUserId,
  readOnly,
  liveSocketRef,
  setLiveEditRequestPending,
  setLiveMeetingStatus,
  isRunningRef,
  liveEditingDisabledRef,
  isRunning,
}) {
  const remoteRunHandlerRef = useRef(null);
  const remoteStopHandlerRef = useRef(null);
  const liveClientIdRef = useRef(
    `client-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`,
  );
  const suppressNextControlBroadcastRef = useRef(false);

  const buildLiveMeetingSnapshot = useCallback(
    () => ({
      name: currentProjectName || "Live Simulation",
      board,
      components,
      connections: wires,
      code,
      projectFiles,
      openCodeTabs,
      activeCodeFileId,
      simulationState: {
        isRunning: Boolean(isRunningRef?.current ?? isRunning),
        isPaused: false,
        updatedAt: new Date().toISOString(),
      },
    }),
    [
      activeCodeFileId,
      board,
      code,
      components,
      currentProjectName,
      isRunning,
      isRunningRef,
      openCodeTabs,
      projectFiles,
      wires,
    ],
  );

  const replaceFilePath = useCallback(
    (oldPath, newPath) => {
      const nextName = String(newPath || "")
        .split("/")
        .pop();
      if (nextName) renameCodeFile(oldPath, nextName);
    },
    [renameCodeFile],
  );

  const applyRemoteSimulationState = useCallback(
    (simState) => {
      if (!simState || typeof simState !== "object") return;
      if (typeof simState.isRunning !== "boolean") return;
      const currentlyRunning = Boolean(isRunningRef?.current);
      if (simState.isRunning === currentlyRunning) return;

      suppressNextControlBroadcastRef.current = true;
      try {
        if (simState.isRunning) {
          remoteRunHandlerRef.current?.({ fromRemote: true });
        } else {
          remoteStopHandlerRef.current?.({ fromRemote: true });
        }
      } finally {
        window.setTimeout(() => {
          suppressNextControlBroadcastRef.current = false;
        }, 250);
      }
    },
    [isRunningRef],
  );

  const applyLiveMeetingSnapshot = useCallback(
    (snapshot) => {
      const normalizedSnapshot =
        snapshot && typeof snapshot === "object" ? snapshot : {};
      // Store canonical snapshot without volatile timestamp so echo comparison stays stable.
      const comparePayload = { ...normalizedSnapshot };
      if (comparePayload.simulationState && typeof comparePayload.simulationState === "object") {
        comparePayload.simulationState = {
          isRunning: Boolean(comparePayload.simulationState.isRunning),
          isPaused: Boolean(comparePayload.simulationState.isPaused),
        };
      }
      lastLiveSyncPayloadRef.current = JSON.stringify(comparePayload);

      const normalizedCircuit = normalizeImportedCircuitData(
        Array.isArray(normalizedSnapshot.components)
          ? normalizedSnapshot.components
          : [],
        Array.isArray(normalizedSnapshot.connections)
          ? normalizedSnapshot.connections
          : [],
      );
      const normalizedFiles = normalizeProjectFiles(
        Array.isArray(normalizedSnapshot.projectFiles)
          ? normalizedSnapshot.projectFiles
          : [],
      );
      const normalizedTabs = normalizeOpenCodeTabs(
        Array.isArray(normalizedSnapshot.openCodeTabs)
          ? normalizedSnapshot.openCodeTabs
          : [],
        normalizedFiles,
      );
      const preferredActive = String(
        normalizedSnapshot.activeCodeFileId || "",
      ).trim();
      const activeId = normalizedFiles.some(
        (file) => file.id === preferredActive && file.id !== "project/diagram.json",
      )
        ? preferredActive
        : normalizedTabs.find((t) => t !== "project/diagram.json") ||
          normalizedFiles.find((f) => f.id !== "project/diagram.json")?.id ||
          "";

      liveApplyingRemoteRef.current = true;
      setBoard(normalizedSnapshot.board || "arduino_uno");
      setCode(normalizedSnapshot.code || "");
      setComponents(normalizedCircuit.components);
      setWires(normalizedCircuit.wires);
      setProjectFiles(normalizedFiles);
      setOpenCodeTabs(normalizedTabs);
      setActiveCodeFileId(activeId);
      setCurrentProjectName(normalizedSnapshot.name || "Live Simulation");
      currentProjectIdRef.current = null;
      setCurrentProjectId(null);
      setHistory({ past: [], future: [] });
      lastCompiledRef.current = null;
      syncWireIds(normalizedCircuit.components, normalizedCircuit.wires);

      window.clearTimeout(liveSyncTimerRef.current);
      liveSyncTimerRef.current = window.setTimeout(() => {
        liveApplyingRemoteRef.current = false;
      }, 180);

      if (normalizedSnapshot.simulationState) {
        applyRemoteSimulationState(normalizedSnapshot.simulationState);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [applyRemoteSimulationState],
  );

  const liveCanEdit =
    !liveMeetingMode ||
    isLiveTeacher ||
    liveGrantedEditorIds.includes(currentLiveUserId);
  const liveEditingDisabled = (liveMeetingMode && !liveCanEdit) || readOnly;

  useEffect(() => {
    isRunningRef.current = isRunning;
  }, [isRunning, isRunningRef]);

  useEffect(() => {
    liveEditingDisabledRef.current = liveEditingDisabled;
  }, [liveEditingDisabled, liveEditingDisabledRef]);

  const broadcastSimulationControl = useCallback(
    (action, extra = {}) => {
      if (!liveMeetingMode || !liveCanEdit) return false;
      if (suppressNextControlBroadcastRef.current || extra?.fromRemote) return false;
      const ws = liveSocketRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;

      const normalizedAction = String(action || "").toLowerCase();
      const runningFlag =
        typeof extra.isRunning === "boolean"
          ? extra.isRunning
          : normalizedAction === "start" || normalizedAction === "play" || normalizedAction === "resume";
      const pausedFlag =
        typeof extra.isPaused === "boolean"
          ? extra.isPaused
          : normalizedAction === "pause";

      try {
        ws.send(
          JSON.stringify({
            type: "simulation_control",
            action: normalizedAction,
            isRunning: runningFlag,
            isPaused: pausedFlag,
            clientId: liveClientIdRef.current,
            sourceClientId: liveClientIdRef.current,
            actorRole: isLiveTeacher ? "teacher" : "student",
            timestamp: new Date().toISOString(),
          }),
        );
        return true;
      } catch (err) {
        console.error("Failed to broadcast simulation_control", err);
        return false;
      }
    },
    [isLiveTeacher, liveCanEdit, liveMeetingMode, liveSocketRef],
  );

  const handleRequestLiveEditAccess = useCallback(() => {
    if (!liveMeetingMode || isLiveTeacher || liveCanEdit) return;
    if (!liveSocketRef.current || liveSocketRef.current.readyState !== WebSocket.OPEN)
      return;
    liveSocketRef.current.send(JSON.stringify({ type: "student:request-edit" }));
    setLiveEditRequestPending(true);
    setLiveMeetingStatus("Edit request sent");
  }, [isLiveTeacher, liveCanEdit, liveMeetingMode, liveSocketRef, setLiveEditRequestPending, setLiveMeetingStatus]);

  const handleRespondToLiveEditRequest = useCallback(
    (requestUserId, decision) => {
      if (!isLiveTeacher) return;
      if (!liveSocketRef.current || liveSocketRef.current.readyState !== WebSocket.OPEN)
        return;
      liveSocketRef.current.send(
        JSON.stringify({
          type: "teacher:set-student-edit-access",
          userId: requestUserId,
          decision,
        }),
      );
    },
    [isLiveTeacher, liveSocketRef],
  );

  const handleEndLiveEditAccess = useCallback(() => {
    if (!liveCanEdit || isLiveTeacher) return;
    if (!liveSocketRef.current || liveSocketRef.current.readyState !== WebSocket.OPEN)
      return;
    liveSocketRef.current.send(JSON.stringify({ type: "student:end-edit-access" }));
    setLiveMeetingStatus("Edit access ended");
  }, [isLiveTeacher, liveCanEdit, liveSocketRef, setLiveMeetingStatus]);

  const handleSendLiveChat = useCallback(
    (text) => {
      const trimmed = String(text || "").trim();
      if (!liveMeetingMode || liveMeetingEnded || !trimmed) return;
      if (!liveSocketRef.current || liveSocketRef.current.readyState !== WebSocket.OPEN)
        return;
      liveSocketRef.current.send(
        JSON.stringify({ type: "session:chat", text: trimmed }),
      );
    },
    [liveMeetingEnded, liveMeetingMode, liveSocketRef],
  );

  const handleEndLiveMeeting = useCallback(async () => {
    if (!isLiveTeacher || !liveSessionCode || liveMeetingEnded) return;
    try {
      if (liveSocketRef.current?.readyState === WebSocket.OPEN) {
        liveSocketRef.current.send(
          JSON.stringify({ type: "teacher:end-meeting" }),
        );
      }
      await endLiveSimulationSession(liveSessionCode);
      setLiveMeetingEnded?.(true);
      setLiveMeetingStatus("Meeting ended");
    } catch (error) {
      console.error("Failed to end live meeting", error);
    }
  }, [isLiveTeacher, liveMeetingEnded, liveSessionCode, liveSocketRef, setLiveMeetingEnded, setLiveMeetingStatus]);

  return {
    buildLiveMeetingSnapshot,
    replaceFilePath,
    applyLiveMeetingSnapshot,
    applyRemoteSimulationState,
    broadcastSimulationControl,
    remoteRunHandlerRef,
    remoteStopHandlerRef,
    liveClientIdRef,
    liveCanEdit,
    liveEditingDisabled,
    handleRequestLiveEditAccess,
    handleRespondToLiveEditRequest,
    handleEndLiveEditAccess,
    handleSendLiveChat,
    handleEndLiveMeeting,
  };
}
