import React, { useState } from 'react';
import { getToken } from '../../../services/authService';
import { buildProjectPayload } from '../projectUtils';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';

export default function PublishCommunityModal({
  isOpen,
  onClose,
  currentProjectName,
  projectDescription,
  setProjectDescription,
  board,
  components,
  wires,
  code,
  projectFiles,
  openCodeTabs,
  activeCodeFileId,
  captureThumbnailRef,
  user,
  onOpenCommunity,
}) {
  const [name, setName] = useState(currentProjectName || 'Untitled Project');
  const [author, setAuthor] = useState(user?.name || user?.username || '');
  const [description, setDescription] = useState(projectDescription || '');
  const [category, setCategory] = useState('General');
  const [difficulty, setDifficulty] = useState('Beginner');
  const [tagsText, setTagsText] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState('');
  const [publishedProject, setPublishedProject] = useState(null);
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const handlePublish = async (e) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Please enter a project title.');
      return;
    }
    setPublishing(true);
    setError('');
    try {
      let thumbnail = '';
      try {
        if (typeof captureThumbnailRef?.current === 'function') {
          thumbnail = (await captureThumbnailRef.current()) || '';
        }
      } catch { /* non-fatal */ }

      const tags = tagsText
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 8);

      const token = getToken();
      if (!token || !user) {
        throw new Error('Please sign in to publish to Community Examples.');
      }
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };

      const payloadPreview = buildProjectPayload({
        name: name.trim(),
        description: description.trim(),
        board: board || 'arduino_uno',
        components: Array.isArray(components) ? components : [],
        wires: Array.isArray(wires) ? wires : [],
      });

      const res = await fetch(`${API_BASE}/community/publish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          author: author.trim() || (user?.name || 'OpenHW User'),
          board: payloadPreview.board || board || 'arduino_uno',
          components: Array.isArray(components) ? components : [],
          connections: Array.isArray(wires) ? wires : [],
          code: code || '',
          projectFiles: Array.isArray(projectFiles) ? projectFiles : [],
          openCodeTabs: Array.isArray(openCodeTabs) ? openCodeTabs : [],
          activeCodeFileId: activeCodeFileId || '',
          thumbnail,
          tags,
          category,
          difficulty,
          exportedAt: new Date().toISOString(),
        }),
      });
      const text = await res.text();
      let data = {};
      try { data = JSON.parse(text); } catch { data = {}; }
      if (!res.ok || !data.success) {
        throw new Error(data.message || `Backend unavailable (${res.status}). Start MongoDB + backend to publish online, or Download JSON below.`);
      }
      if (typeof setProjectDescription === 'function') {
        setProjectDescription(description.trim());
      }
      setPublishedProject(data.project);
    } catch (err) {
      setError(err?.message || 'Failed to publish project.');
    } finally {
      setPublishing(false);
    }
  };

  const shareUrl = publishedProject
    ? `${window.location.origin}/community/${publishedProject._id}`
    : '';
  const simulatorShareUrl = publishedProject
    ? `${window.location.origin}/simulator?community=${publishedProject._id}`
    : '';

  const handleDownloadJson = () => {
    const payload = buildProjectPayload({
      name: name.trim() || currentProjectName || 'Untitled Project',
      description: description.trim(),
      author: author.trim() || (user?.name || 'Anonymous Maker'),
      exportedAt: new Date().toISOString(),
      board: board || 'arduino_uno',
      components: Array.isArray(components) ? components : [],
      wires: Array.isArray(wires) ? wires : [],
      code: code || '',
      projectFiles: Array.isArray(projectFiles) ? projectFiles : [],
      openCodeTabs: Array.isArray(openCodeTabs) ? openCodeTabs : [],
      activeCodeFileId: activeCodeFileId || '',
    });
    if (publishedProject?._id) {
      payload.communityId = publishedProject._id;
      payload.communityUrl = shareUrl;
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(payload.name || 'workflow').replace(/[^a-zA-Z0-9._-]/g, '_')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleNativeShare = async () => {
    if (!shareUrl) return;
    if (navigator.share) {
      try {
        await navigator.share({
          title: publishedProject?.name || name,
          text: description.trim() || 'Check out this OpenHW Studio circuit!',
          url: shareUrl,
        });
        return;
      } catch { /* fall back to clipboard */ }
    }
    navigator.clipboard?.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(2, 6, 23, 0.72)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 480,
          background: 'var(--bg2, #0f172a)',
          border: '1px solid var(--border, #334155)',
          borderRadius: 14,
          padding: 20,
          color: 'var(--text, #f8fafc)',
          boxShadow: '0 20px 50px rgba(0,0,0,0.45)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Publish to Community Examples</h3>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: 'var(--text3, #94a3b8)', cursor: 'pointer', fontSize: 18 }}
          >
            ×
          </button>
        </div>

        {publishedProject ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ padding: 12, borderRadius: 10, background: 'rgba(16, 185, 129, 0.14)', border: '1px solid rgba(16, 185, 129, 0.4)', fontSize: 13 }}>
              Published <strong>{publishedProject.name}</strong> to Community Examples!
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 11, color: 'var(--text3, #94a3b8)' }}>Community Preview Link</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  readOnly
                  value={shareUrl}
                  style={{
                    flex: 1,
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border, #334155)',
                    background: 'var(--bg, #020617)',
                    color: 'var(--text, #f8fafc)',
                    fontSize: 12,
                  }}
                />
                <button
                  type="button"
                  onClick={handleNativeShare}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 8,
                    border: 'none',
                    background: 'var(--accent, #3b82f6)',
                    color: '#fff',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {copied ? 'Copied!' : 'Share Link'}
                </button>
              </div>
              <span style={{ fontSize: 11, color: 'var(--text3, #94a3b8)', marginTop: 4 }}>Direct Simulator Link</span>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  readOnly
                  value={simulatorShareUrl}
                  style={{
                    flex: 1,
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border, #334155)',
                    background: 'var(--bg, #020617)',
                    color: 'var(--text, #f8fafc)',
                    fontSize: 12,
                  }}
                />
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(simulatorShareUrl)}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border, #334155)',
                    background: 'transparent',
                    color: 'var(--text, #f8fafc)',
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  Copy
                </button>
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 6 }}>
              <button
                type="button"
                onClick={handleDownloadJson}
                style={{
                  padding: '8px 14px',
                  borderRadius: 8,
                  border: '1px solid var(--border, #334155)',
                  background: 'transparent',
                  color: 'var(--text, #f8fafc)',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                Share as JSON
              </button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  onClick={onClose}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 8,
                    border: '1px solid var(--border, #334155)',
                    background: 'transparent',
                    color: 'var(--text, #f8fafc)',
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenCommunity?.();
                  }}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 8,
                    border: 'none',
                    background: 'var(--accent, #3b82f6)',
                    color: '#fff',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  View in Community
                </button>
              </div>
            </div>
          </div>
        ) : !user || !getToken() ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 13, lineHeight: 1.5, padding: 12, borderRadius: 10, background: 'rgba(59, 130, 246, 0.12)', border: '1px solid rgba(59, 130, 246, 0.35)', color: 'var(--text2, #cbd5e1)' }}>
              <strong>Sign in required to publish</strong><br />
              Only signed-in users can publish to Community Examples so you can manage, edit, or delete your published projects later. You can still download your workflow as JSON anytime.
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                onClick={handleDownloadJson}
                style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid var(--border, #334155)', background: 'transparent', color: 'var(--text, #f8fafc)', fontSize: 12, cursor: 'pointer' }}
              >
                Download JSON
              </button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  onClick={onClose}
                  style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid var(--border, #334155)', background: 'transparent', color: 'var(--text, #f8fafc)', fontSize: 12, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    window.location.href = '/login';
                  }}
                  style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: 'var(--accent, #3b82f6)', color: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                >
                  Sign In
                </button>
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={handlePublish} style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span>Project Title *</span>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. ESP32 OLED Weather Display"
                style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border, #334155)', background: 'var(--bg, #020617)', color: 'var(--text, #f8fafc)', fontSize: 13 }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span>Author Name</span>
              <input
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder={user?.name || 'Anonymous Maker'}
                style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border, #334155)', background: 'var(--bg, #020617)', color: 'var(--text, #f8fafc)', fontSize: 13 }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span>Description</span>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Explain wiring, libraries, and how this workflow works..."
                style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border, #334155)', background: 'var(--bg, #020617)', color: 'var(--text, #f8fafc)', fontSize: 13, resize: 'vertical' }}
              />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span>Category</span>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border, #334155)', background: 'var(--bg, #020617)', color: 'var(--text, #f8fafc)', fontSize: 13 }}
                >
                  <option value="General">General</option>
                  <option value="IoT">IoT</option>
                  <option value="Display">Display</option>
                  <option value="Sensors">Sensors</option>
                  <option value="Robotics">Robotics</option>
                  <option value="Audio">Audio</option>
                  <option value="Beginner">Beginner</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
                <span>Difficulty</span>
                <select
                  value={difficulty}
                  onChange={(e) => setDifficulty(e.target.value)}
                  style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border, #334155)', background: 'var(--bg, #020617)', color: 'var(--text, #f8fafc)', fontSize: 13 }}
                >
                  <option value="Beginner">Beginner</option>
                  <option value="Intermediate">Intermediate</option>
                  <option value="Advanced">Advanced</option>
                </select>
              </label>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span>Tags (comma separated)</span>
              <input
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="esp32, oled, i2c, sensor"
                style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border, #334155)', background: 'var(--bg, #020617)', color: 'var(--text, #f8fafc)', fontSize: 13 }}
              />
            </label>
            {error && (
              <div style={{ color: '#f87171', fontSize: 12 }}>{error}</div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 6 }}>
              <button
                type="button"
                onClick={handleDownloadJson}
                style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid var(--border, #334155)', background: 'transparent', color: 'var(--text, #f8fafc)', fontSize: 12, cursor: 'pointer' }}
              >
                Download JSON
              </button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  onClick={onClose}
                  style={{ padding: '8px 14px', borderRadius: 8, border: '1px solid var(--border, #334155)', background: 'transparent', color: 'var(--text, #f8fafc)', fontSize: 12, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={publishing}
                  style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: 'var(--accent, #3b82f6)', color: '#fff', fontSize: 12, fontWeight: 600, cursor: publishing ? 'wait' : 'pointer', opacity: publishing ? 0.7 : 1 }}
                >
                  {publishing ? 'Publishing...' : 'Publish & Get Link'}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

