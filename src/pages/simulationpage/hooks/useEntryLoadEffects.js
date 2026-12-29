import { useEffect, useRef } from "react";
import {
  fetchSharedSimulation,
  fetchLiveSimulationSession,
  buildLiveSimulationWsUrl,
} from "../../../services/simulatorService.js";
import { listProjects } from "../../../services/projectStore.js";
import { syncWireIds } from "../utils/powerRails";

const HEARTBEAT_INTERVAL_MS = 20_000;
const RECONNECT_BASE_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 15_000;
const FATAL_CLOSE_CODES = new Set([4001, 4003, 4004, 4401, 4403, 4404]);

/**
 * Entry-load effects domain (project restore, dashboard loadId, shared link,
 * live session REST hydrate, resilient live WebSocket w/ heartbeat + reconnect
 * + Play/Stop simulation_control sync).
 */
export function useEntryLoadEffects({
  assessmentMode,
  projectName,
  shareId,
  liveSessionCode,
  assessmentParams,
  user,
  handleLoadProject,
  setRestoreProjectPrompt,
  location,
  justSharedRef,
  setBoard,
  setCode,
  setComponents,
  setWires,
  setProjectFiles,
  setOpenCodeTabs,
  setActiveCodeFileId,
  setCurrentProjectId,
  currentProjectIdRef,
  setCurrentProjectName,
  setHistory,
  lastCompiledRef,
  token,
  setLiveMeetingShareCode,
  setLiveMeetingMeta,
  setLiveMeetingParticipantCounts,
  setLiveParticipants,
  setLiveChatMessages,
  setLiveUnreadChatCount,
  setLiveMeetingEnded,
  livePanelTabRef,
  setLiveGrantedEditorIds,
  setLiveGrantedEditors,
  setLivePendingEditRequests,
  setLiveMeetingStatus,
  isLiveTeacher,
  applyLiveMeetingSnapshot,
  applyRemoteSimulationState,
  liveClientIdRef,
  liveMeetingMode,
  liveSocketRef,
  currentLiveUserId,
  setLiveEditRequestPending,
}) {
  // Keep latest callbacks in refs so unrelated renders NEVER tear down the WS.
  const applySnapshotRef = useRef(applyLiveMeetingSnapshot);
  const applySimStateRef = useRef(applyRemoteSimulationState);
  const statusSetterRef = useRef(setLiveMeetingStatus);
  const currentUserIdRef = useRef(currentLiveUserId);

  useEffect(() => { applySnapshotRef.current = applyLiveMeetingSnapshot; }, [applyLiveMeetingSnapshot]);
  useEffect(() => { applySimStateRef.current = applyRemoteSimulationState; }, [applyRemoteSimulationState]);
  useEffect(() => { statusSetterRef.current = setLiveMeetingStatus; }, [setLiveMeetingStatus]);
  useEffect(() => { currentUserIdRef.current = currentLiveUserId; }, [currentLiveUserId]);

  // ── Project: load most-recent project on first mount ─────────────────────
  useEffect(() => {
    if (
      assessmentMode ||
      projectName ||
      shareId ||
      liveSessionCode ||
      assessmentParams.get("circuit")
    )
      return;

    const owner = user?.email || "guest";
    listProjects(owner).then((projects) => {
      if (projects.length === 0) return;
      const latest = projects[0];
      const isSessionActive = sessionStorage.getItem("ohw_session_active");
      if (isSessionActive) {
        handleLoadProject(latest);
      } else {
        sessionStorage.setItem("ohw_session_active", "1");
        setRestoreProjectPrompt(latest);
      }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Load project from dashboard card click ───────────────────────────────
  useEffect(() => {
    const loadId = location.state?.loadProjectId;
    if (!loadId) return;
    import("../../../services/projectStore.js").then(({ loadProject }) => {
      loadProject(loadId).then((proj) => {
        if (proj) handleLoadProject(proj);
      });
    });
    window.history.replaceState({}, document.title);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Load shared simulation ───────────────────────────────────────────────
  useEffect(() => {
    if (!shareId || shareId === "new") return;
    if (justSharedRef.current === shareId) {
      justSharedRef.current = null;
      return;
    }

    let cancelled = false;
    const loadSharedProject = async () => {
      try {
        const sharedProject = await fetchSharedSimulation(shareId);
        if (!sharedProject || cancelled) return;

        setBoard(sharedProject.board || "arduino_uno");
        setCode(sharedProject.code || "");
        setComponents(sharedProject.components || []);
        setWires(sharedProject.connections || []);
        setProjectFiles(
          Array.isArray(sharedProject.projectFiles) ? sharedProject.projectFiles : [],
        );
        setOpenCodeTabs(
          Array.isArray(sharedProject.openCodeTabs) ? sharedProject.openCodeTabs : [],
        );
        setActiveCodeFileId(sharedProject.activeCodeFileId || "");
        syncWireIds(sharedProject.components || [], sharedProject.connections || []);
        currentProjectIdRef.current = null;
        setCurrentProjectId(null);
        setCurrentProjectName(sharedProject.name || "Shared Simulation");
        setHistory({ past: [], future: [] });
        lastCompiledRef.current = null;
      } catch (error) {
        console.error("Failed to load shared simulation", error);
        if (!cancelled) {
          alert(
            error?.response?.data?.message ||
              error.message ||
              "Failed to load shared simulation.",
          );
        }
      }
    };

    loadSharedProject();
    return () => {
      cancelled = true;
    };
  }, [shareId]);

  // ── Hydrate live simulation session via REST ─────────────────────────────
  useEffect(() => {
    if (!liveSessionCode || !token) return;

    let cancelled = false;
    const loadLiveSession = async () => {
      try {
        const session = await fetchLiveSimulationSession(liveSessionCode);
        if (!session || cancelled) return;

        setLiveMeetingShareCode(session.sessionCode || liveSessionCode);
        setLiveMeetingMeta(session);
        setLiveMeetingParticipantCounts(
          session.participantCounts || { total: 0, teachers: 0, students: 0, others: 0 },
        );
        setLiveParticipants?.(Array.isArray(session.participants) ? session.participants : []);
        setLiveChatMessages?.(Array.isArray(session.chatMessages) ? session.chatMessages : []);
        setLiveMeetingEnded?.(session.status === "ended");
        setLiveGrantedEditorIds(session.permissions?.grantedEditorIds || []);
        setLiveGrantedEditors(session.permissions?.grantedEditors || []);
        setLivePendingEditRequests(session.permissions?.pendingEditRequests || []);
        statusSetterRef.current?.(
          session.status === "ended"
            ? "Meeting ended"
            : isLiveTeacher
              ? "Hosting live session"
              : "Connected to live session",
        );
        applySnapshotRef.current?.(session.snapshot || {});
        if (session.simulationState) {
          applySimStateRef.current?.(session.simulationState);
        }
      } catch (error) {
        console.error("Failed to load live simulation", error);
        if (!cancelled) {
          if (error?.response?.status === 410) {
            setLiveMeetingEnded?.(true);
            statusSetterRef.current?.("Meeting ended");
          } else {
            statusSetterRef.current?.("Connection failed");
            alert(
              error?.response?.data?.message ||
                error.message ||
                "Failed to load live simulation.",
            );
          }
        }
      }
    };

    loadLiveSession();
    return () => {
      cancelled = true;
    };
  }, [isLiveTeacher, liveSessionCode, token]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Resilient live simulation WebSocket (heartbeat + exponential reconnect)
  useEffect(() => {
    if (!liveMeetingMode || !token || !liveSessionCode) return;

    let unmounted = false;
    let sessionEnded = false;
    let reconnectAttempt = 0;
    let reconnectTimer = null;
    let heartbeatTimer = null;
    let activeSocket = null;

    const clearTimers = () => {
      if (heartbeatTimer) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (unmounted || sessionEnded) return;
      reconnectAttempt += 1;
      const base = Math.min(
        RECONNECT_MAX_DELAY_MS,
        RECONNECT_BASE_DELAY_MS * Math.pow(2, reconnectAttempt - 1),
      );
      const jitter = Math.floor(Math.random() * 400);
      const delay = base + jitter;
      statusSetterRef.current?.(`Reconnecting in ${Math.ceil(delay / 1000)}s…`);
      reconnectTimer = window.setTimeout(connect, delay);
    };

    const connect = () => {
      if (unmounted || sessionEnded) return;
      clearTimers();

      const clientId = liveClientIdRef?.current || "";
      const socketUrl = buildLiveSimulationWsUrl(
        liveSessionCode,
        isLiveTeacher ? "teacher" : "student",
        { clientId },
      );

      let socket;
      try {
        socket = new WebSocket(socketUrl);
      } catch (err) {
        console.error("Failed to open live WebSocket", err);
        scheduleReconnect();
        return;
      }

      activeSocket = socket;
      liveSocketRef.current = socket;
      statusSetterRef.current?.(
        reconnectAttempt > 0
          ? "Reconnecting live session…"
          : isLiveTeacher
            ? "Connecting teacher session…"
            : "Joining live session…",
      );

      socket.onopen = () => {
        if (unmounted || activeSocket !== socket) {
          socket.close();
          return;
        }
        reconnectAttempt = 0;
        statusSetterRef.current?.(
          isLiveTeacher ? "Hosting live session" : "Watching teacher updates",
        );

        heartbeatTimer = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            try {
              socket.send(JSON.stringify({ type: "session:ping", ts: Date.now() }));
            } catch {
              // ignore send errors; onclose will handle reconnect
            }
          }
        }, HEARTBEAT_INTERVAL_MS);
      };

      socket.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          if (
            payload.type === "pong" ||
            payload.type === "ping" ||
            payload.type === "session:pong" ||
            payload.type === "session:ping"
          ) {
            if (
              (payload.type === "ping" || payload.type === "session:ping") &&
              socket.readyState === WebSocket.OPEN
            ) {
              socket.send(
                JSON.stringify({
                  type: payload.type === "session:ping" ? "session:pong" : "pong",
                  ts: Date.now(),
                }),
              );
            }
            return;
          }

          if (payload.type === "session:welcome" && payload.session) {
            setLiveMeetingMeta(payload.session);
            setLiveMeetingShareCode(payload.session.sessionCode || liveSessionCode);
            setLiveMeetingParticipantCounts(
              payload.session.participantCounts || {
                total: 0,
                teachers: 0,
                students: 0,
                others: 0,
              },
            );
            setLiveParticipants?.(
              Array.isArray(payload.session.participants)
                ? payload.session.participants
                : [],
            );
            setLiveChatMessages?.(
              Array.isArray(payload.session.chatMessages)
                ? payload.session.chatMessages
                : [],
            );
            setLiveMeetingEnded?.(payload.session.status === "ended");
            setLiveGrantedEditorIds(payload.session.permissions?.grantedEditorIds || []);
            setLiveGrantedEditors(payload.session.permissions?.grantedEditors || []);
            const pendingReqs = payload.session.permissions?.pendingEditRequests || [];
            setLivePendingEditRequests(pendingReqs);
            if (!isLiveTeacher) {
              const myPending = pendingReqs.some(
                (req) => String(req?.userId || req?.id || req) === currentUserIdRef.current,
              );
              setLiveEditRequestPending(myPending);
            }
            applySnapshotRef.current?.(payload.session.snapshot || {});
            const simState =
              payload.session.simulationState ||
              payload.session.snapshot?.simulationState;
            if (simState) {
              applySimStateRef.current?.(simState);
            }
            return;
          }

          if (payload.type === "session:update") {
            const sourceRole = String(payload.sourceRole || "").trim();
            const sourceUserId = String(payload.sourceUserId || "").trim();
            const sourceClientId = String(payload.sourceClientId || payload.clientId || "").trim();
            const myClientId = liveClientIdRef?.current || "";
            const isOwnEcho =
              (sourceClientId && myClientId && sourceClientId === myClientId) ||
              (!sourceClientId && sourceUserId && sourceUserId === currentUserIdRef.current);

            if (!isOwnEcho) {
              statusSetterRef.current?.(
                sourceRole === "student"
                  ? "Receiving collaborator updates"
                  : "Receiving live updates",
              );
              applySnapshotRef.current?.(payload.snapshot || {});
            }
            return;
          }

          if (payload.type === "simulation_control") {
            const sourceClientId = String(payload.sourceClientId || payload.clientId || "").trim();
            const myClientId = liveClientIdRef?.current || "";
            if (sourceClientId && myClientId && sourceClientId === myClientId) {
              return;
            }
            const nextIsRunning =
              typeof payload.isRunning === "boolean"
                ? payload.isRunning
                : payload.action === "start" || payload.action === "play" || payload.action === "resume";
            statusSetterRef.current?.(
              nextIsRunning ? "Simulation started by host" : "Simulation stopped by host",
            );
            applySimStateRef.current?.({
              isRunning: nextIsRunning,
              isPaused: Boolean(payload.isPaused),
            });
            return;
          }

          if (payload.type === "session:participants") {
            setLiveMeetingParticipantCounts(
              payload.participantCounts || { total: 0, teachers: 0, students: 0, others: 0 },
            );
            if (Array.isArray(payload.participants)) {
              setLiveParticipants?.(payload.participants);
            }
            return;
          }

          if (payload.type === "permissions:update") {
            setLiveGrantedEditorIds(payload.permissions?.grantedEditorIds || []);
            setLiveGrantedEditors(payload.permissions?.grantedEditors || []);
            setLivePendingEditRequests(payload.permissions?.pendingEditRequests || []);
            if (Array.isArray(payload.participants)) {
              setLiveParticipants?.(payload.participants);
            }
            if (!isLiveTeacher && String(payload.userId || "") === currentUserIdRef.current) {
              setLiveEditRequestPending(false);
              if (payload.decision === "approve") {
                statusSetterRef.current?.("Teacher granted you screen control");
              } else if (payload.decision === "revoke") {
                statusSetterRef.current?.("Teacher revoked your screen control");
              } else if (payload.decision === "deny") {
                statusSetterRef.current?.("Edit request declined");
              }
            }
            return;
          }

          if (payload.type === "session:ended" || payload.type === "session_ended") {
            sessionEnded = true;
            clearTimers();
            statusSetterRef.current?.("Session ended by host");
          }

          if (payload.type === "session:chat" && payload.message) {
            setLiveChatMessages?.((prev) => {
              if (prev.some((m) => m.id === payload.message.id)) return prev;
              return [...prev, payload.message];
            });
            if (livePanelTabRef?.current !== "chat") {
              setLiveUnreadChatCount?.((count) => count + 1);
            }
          }

          if (payload.type === "session:ended") {
            setLiveMeetingEnded?.(true);
            setLiveMeetingStatus("Meeting ended");
          }
        } catch (error) {
          console.error("Failed to parse live simulation message", error);
        }
      };

      socket.onerror = () => {
        if (activeSocket === socket && !unmounted) {
          statusSetterRef.current?.("Connection interrupted");
        }
      };

      socket.onclose = (event) => {
        if (heartbeatTimer) {
          window.clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        // Do NOT clobber a newer replacement socket!
        if (liveSocketRef.current === socket) {
          liveSocketRef.current = null;
        }
        if (activeSocket !== socket || unmounted) return;
        if (sessionEnded || FATAL_CLOSE_CODES.has(event?.code)) {
          statusSetterRef.current?.(
            sessionEnded ? "Session ended by host" : "Disconnected (session unavailable)",
          );
          return;
        }
        scheduleReconnect();
      };
    };

    connect();

    return () => {
      unmounted = true;
      clearTimers();
      const s = activeSocket;
      activeSocket = null;
      if (s) {
        if (liveSocketRef.current === s) {
          liveSocketRef.current = null;
        }
        try {
          s.close(1000, "component unmount");
        } catch {
          // ignore
        }
      }
    };
  }, [isLiveTeacher, liveMeetingMode, liveSessionCode, token]); // eslint-disable-line react-hooks/exhaustive-deps
}
