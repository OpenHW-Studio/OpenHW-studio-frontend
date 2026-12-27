import React, { useEffect, useRef, useState } from "react";
import { Check, MessageSquare, Send, Shield, ShieldOff, Users, X } from "lucide-react";

const formatChatTime = (iso) => {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
};

export function LiveMeetingPanel({
  activeTab,
  onChangeTab,
  onClose,
  isLiveTeacher,
  liveCanEdit,
  liveEditRequestPending,
  currentUserId,
  participants = [],
  chatMessages = [],
  unreadChatCount = 0,
  meetingEnded = false,
  onRespondEditRequest,
  onRequestEditAccess,
  onEndEditAccess,
  onSendChat,
}) {
  const [draft, setDraft] = useState("");
  const chatEndRef = useRef(null);

  useEffect(() => {
    if (activeTab === "chat") {
      chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [activeTab, chatMessages.length]);

  if (!activeTab) return null;

  const onlineCount = participants.filter((p) => p.online).length;
  const pendingCount = participants.filter((p) => p.hasPendingRequest).length;

  const handleSubmitChat = (e) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || meetingEnded) return;
    onSendChat?.(trimmed);
    setDraft("");
  };

  return (
    <aside
      aria-label="Live Meeting Panel"
      style={{
        position: "fixed",
        top: 96,
        right: 14,
        bottom: 14,
        width: "min(350px, 92vw)",
        zIndex: 9990,
        display: "flex",
        flexDirection: "column",
        background: "var(--card, #ffffff)",
        color: "var(--text, #0f172a)",
        border: "1px solid var(--border, #dbe6f2)",
        borderRadius: 16,
        boxShadow: "0 20px 50px rgba(15, 23, 42, 0.22)",
        overflow: "hidden",
      }}
    >
      {/* Header Tabs */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "10px 12px",
          borderBottom: "1px solid var(--border, #e2e8f0)",
          background: "var(--bg2, #f8fafc)",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", gap: 6, flex: 1 }}>
          <button
            type="button"
            onClick={() => onChangeTab("participants")}
            style={{
              flex: 1,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              padding: "7px 10px",
              borderRadius: 10,
              border: "1px solid transparent",
              background: activeTab === "participants" ? "var(--accent, #0284c7)" : "transparent",
              color: activeTab === "participants" ? "#fff" : "var(--text2, #475569)",
              fontSize: 12.5,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            <Users size={14} />
            <span>Participants ({onlineCount})</span>
            {isLiveTeacher && pendingCount > 0 && (
              <span
                style={{
                  padding: "1px 6px",
                  borderRadius: 999,
                  background: "#f59e0b",
                  color: "#fff",
                  fontSize: 10.5,
                }}
              >
                {pendingCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onChangeTab("chat")}
            style={{
              flex: 1,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              padding: "7px 10px",
              borderRadius: 10,
              border: "1px solid transparent",
              background: activeTab === "chat" ? "var(--accent, #0284c7)" : "transparent",
              color: activeTab === "chat" ? "#fff" : "var(--text2, #475569)",
              fontSize: 12.5,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            <MessageSquare size={14} />
            <span>Chat</span>
            {activeTab !== "chat" && unreadChatCount > 0 && (
              <span
                style={{
                  padding: "1px 6px",
                  borderRadius: 999,
                  background: "#ef4444",
                  color: "#fff",
                  fontSize: 10.5,
                }}
              >
                {unreadChatCount}
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close live meeting panel"
          style={{
            width: 28,
            height: 28,
            borderRadius: 8,
            border: "1px solid var(--border, #e2e8f0)",
            background: "transparent",
            color: "var(--text2, #64748b)",
            display: "grid",
            placeItems: "center",
            cursor: "pointer",
          }}
        >
          <X size={15} />
        </button>
      </div>

      {/* Body */}
      {activeTab === "participants" ? (
        <div style={{ flex: 1, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          {isLiveTeacher && (
            <div
              style={{
                padding: "8px 10px",
                borderRadius: 10,
                background: "rgba(2, 132, 199, 0.08)",
                color: "var(--text2, #334155)",
                fontSize: 12,
                lineHeight: 1.4,
              }}
            >
              Grant or revoke screen control directly for any student, or approve incoming requests.
            </div>
          )}

          {participants.length === 0 ? (
            <p style={{ fontSize: 13, color: "var(--text3, #64748b)", textAlign: "center", marginTop: 24 }}>
              No participants yet.
            </p>
          ) : (
            participants.map((person) => {
              const isTeacherRow = person.role === "teacher";
              const isSelf = String(person.userId) === String(currentUserId);
              return (
                <div
                  key={`${person.role}-${person.userId}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    padding: "10px 12px",
                    borderRadius: 12,
                    border: person.hasPendingRequest
                      ? "1px solid #f59e0b"
                      : "1px solid var(--border, #e2e8f0)",
                    background: person.online ? "var(--bg, #fff)" : "var(--bg2, #f8fafc)",
                    opacity: person.online ? 1 : 0.68,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span
                        title={person.online ? "Online" : "Offline"}
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          background: person.online ? "#22c55e" : "#94a3b8",
                          flexShrink: 0,
                        }}
                      />
                      <strong
                        style={{
                          fontSize: 13,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {person.userName} {isSelf ? "(You)" : ""}
                      </strong>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4, flexWrap: "wrap" }}>
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 700,
                          padding: "2px 7px",
                          borderRadius: 999,
                          background: isTeacherRow ? "#dbeafe" : "#f1f5f9",
                          color: isTeacherRow ? "#1d4ed8" : "#475569",
                        }}
                      >
                        {isTeacherRow ? "Host (Teacher)" : person.online ? "Online" : "Not joined"}
                      </span>

                      {!isTeacherRow && person.canEdit && (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            padding: "2px 7px",
                            borderRadius: 999,
                            background: "#dcfce7",
                            color: "#15803d",
                          }}
                        >
                          Screen Control
                        </span>
                      )}

                      {!isTeacherRow && person.hasPendingRequest && (
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            padding: "2px 7px",
                            borderRadius: 999,
                            background: "#fef3c7",
                            color: "#b45309",
                          }}
                        >
                          Requested Control
                        </span>
                      )}
                    </div>
                  </div>

                  {isLiveTeacher && !isTeacherRow && !meetingEnded && person.online && (
                    <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                      {person.hasPendingRequest ? (
                        <>
                          <button
                            type="button"
                            onClick={() => onRespondEditRequest?.(person.userId, "approve")}
                            title="Approve screen control"
                            style={{
                              padding: "5px 9px",
                              borderRadius: 8,
                              border: "none",
                              background: "#16a34a",
                              color: "#fff",
                              fontSize: 11.5,
                              fontWeight: 700,
                              cursor: "pointer",
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                            }}
                          >
                            <Check size={12} /> Allow
                          </button>
                          <button
                            type="button"
                            onClick={() => onRespondEditRequest?.(person.userId, "deny")}
                            title="Deny request"
                            style={{
                              padding: "5px 8px",
                              borderRadius: 8,
                              border: "1px solid var(--border, #cbd5e1)",
                              background: "transparent",
                              color: "var(--text2, #475569)",
                              fontSize: 11.5,
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                          >
                            Deny
                          </button>
                        </>
                      ) : person.canEdit ? (
                        <button
                          type="button"
                          onClick={() => onRespondEditRequest?.(person.userId, "revoke")}
                          title="Revoke screen control"
                          style={{
                            padding: "5px 9px",
                            borderRadius: 8,
                            border: "1px solid #fecaca",
                            background: "#fef2f2",
                            color: "#b91c1c",
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: "pointer",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                          }}
                        >
                          <ShieldOff size={12} /> Revoke
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onRespondEditRequest?.(person.userId, "approve")}
                          title="Give screen control to this student"
                          style={{
                            padding: "5px 9px",
                            borderRadius: 8,
                            border: "1px solid #bae6fd",
                            background: "#e0f2fe",
                            color: "#0369a1",
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: "pointer",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                          }}
                        >
                          <Shield size={12} /> Give Control
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {!isLiveTeacher && !meetingEnded && (
            <div style={{ marginTop: "auto", paddingTop: 10, borderTop: "1px solid var(--border, #e2e8f0)" }}>
              {liveCanEdit ? (
                <button
                  type="button"
                  onClick={onEndEditAccess}
                  style={{
                    width: "100%",
                    padding: "9px 12px",
                    borderRadius: 10,
                    border: "1px solid #fecaca",
                    background: "#fef2f2",
                    color: "#b91c1c",
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  Release Screen Control
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onRequestEditAccess}
                  disabled={liveEditRequestPending}
                  style={{
                    width: "100%",
                    padding: "9px 12px",
                    borderRadius: 10,
                    border: "none",
                    background: liveEditRequestPending ? "#94a3b8" : "#f59e0b",
                    color: "#fff",
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: liveEditRequestPending ? "default" : "pointer",
                  }}
                >
                  {liveEditRequestPending ? "Screen Control Requested..." : "Request Screen Control"}
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
          <div style={{ flex: 1, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
            {chatMessages.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--text3, #64748b)", textAlign: "center", marginTop: 28 }}>
                No messages yet. Say hello to the class!
              </p>
            ) : (
              chatMessages.map((msg) => {
                const isSelf = String(msg.userId) === String(currentUserId);
                const isTeacherMsg = msg.role === "teacher";
                return (
                  <div
                    key={msg.id}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: isSelf ? "flex-end" : "flex-start",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 3 }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: "var(--text2, #475569)" }}>
                        {isSelf ? "You" : msg.userName}
                      </span>
                      <span
                        style={{
                          fontSize: 9.5,
                          fontWeight: 700,
                          padding: "1px 5px",
                          borderRadius: 999,
                          background: isTeacherMsg ? "#dbeafe" : "#f1f5f9",
                          color: isTeacherMsg ? "#1d4ed8" : "#64748b",
                        }}
                      >
                        {isTeacherMsg ? "Teacher" : "Student"}
                      </span>
                      <span style={{ fontSize: 10, color: "var(--text3, #94a3b8)" }}>
                        {formatChatTime(msg.createdAt)}
                      </span>
                    </div>
                    <div
                      style={{
                        maxWidth: "85%",
                        padding: "8px 11px",
                        borderRadius: 12,
                        background: isSelf ? "var(--accent, #0284c7)" : "var(--bg2, #f1f5f9)",
                        color: isSelf ? "#fff" : "var(--text, #0f172a)",
                        fontSize: 13,
                        lineHeight: 1.4,
                        wordBreak: "break-word",
                      }}
                    >
                      {msg.text}
                    </div>
                  </div>
                );
              })
            )}
            <div ref={chatEndRef} />
          </div>

          <form
            onSubmit={handleSubmitChat}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: 10,
              borderTop: "1px solid var(--border, #e2e8f0)",
              background: "var(--bg2, #f8fafc)",
            }}
          >
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={meetingEnded ? "Meeting ended" : "Message everyone..."}
              disabled={meetingEnded}
              maxLength={500}
              style={{
                flex: 1,
                padding: "8px 11px",
                borderRadius: 10,
                border: "1px solid var(--border, #cbd5e1)",
                background: "var(--card, #fff)",
                color: "var(--text, #0f172a)",
                fontSize: 13,
                outline: "none",
              }}
            />
            <button
              type="submit"
              disabled={meetingEnded || !draft.trim()}
              aria-label="Send chat message"
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                border: "none",
                background: meetingEnded || !draft.trim() ? "#94a3b8" : "var(--accent, #0284c7)",
                color: "#fff",
                display: "grid",
                placeItems: "center",
                cursor: meetingEnded || !draft.trim() ? "default" : "pointer",
                flexShrink: 0,
              }}
            >
              <Send size={15} />
            </button>
          </form>
        </div>
      )}
    </aside>
  );
}

export default React.memo(LiveMeetingPanel);
