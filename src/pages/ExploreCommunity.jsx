import { useEffect, useState, useRef } from 'react'
import { useNavigate, useSearchParams, useParams } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { getToken, getAdminToken, getAdminUser } from '../services/authService'
import CircuitJsonPreview from '../components/CircuitJsonPreview'

const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';

const BOARD_ICONS = {
  arduino_uno: 'A',
  'openhw-arduino-uno': 'A',
  'openhw-arduino-mega': 'A',
  'openhw-arduino-nano': 'A',
  'esp-32': 'E',
  esp32: 'E',
  'openhw-esp32sc': 'E',
  'openhw-esp32s3': 'E',
  'openhw-esp32c3': 'E',
  'openhw-esp32c6': 'E',
  'openhw-esp32c61': 'E',
  'openhw-esp32h2': 'E',
  'openhw-esp32s31': 'E',
  'openhw-esp32p4': 'E',
  'openhw-esp32mosaico': 'E',
  pico: 'P',
  'openhw-pico': 'P',
  'openhw-pico2': 'P',
  'openhw-pico-2354b': 'P',
  'openhw-rp2040': 'P',
  'openhw-stm32f1': 'S',
  'openhw-stm32f4': 'S',
};

function getBoardLabel(type) {
  const map = {
    arduino_uno: 'Arduino Uno',
    'openhw-arduino-uno': 'Arduino Uno',
    'openhw-arduino-mega': 'Arduino Mega',
    'openhw-arduino-nano': 'Arduino Nano',
    'esp-32': 'ESP32',
    esp32: 'ESP32',
    'openhw-esp32sc': 'ESP32',
    'openhw-esp32s3': 'ESP32-S3',
    'openhw-esp32c3': 'ESP32-C3',
    'openhw-esp32c6': 'ESP32-C6',
    'openhw-esp32c61': 'ESP32-C61',
    'openhw-esp32h2': 'ESP32-H2',
    'openhw-esp32s31': 'ESP32-S31',
    'openhw-esp32p4': 'ESP32-P4',
    'openhw-esp32mosaico': 'ESP-Mosaico',
    pico: 'Raspberry Pi Pico',
    'openhw-pico': 'Raspberry Pi Pico',
    'openhw-pico2': 'Raspberry Pi Pico 2',
    'openhw-pico-2354b': 'Clintech Pico (RP2354B)',
    'openhw-rp2040': 'Raspberry Pi Pico',
    'openhw-stm32f1': 'STM32F1',
    'openhw-stm32f4': 'STM32F4',
  }
  return map[type] || String(type || 'Board').replace(/^openhw-/, '')
}

export default function ExploreCommunity() {
  const navigate = useNavigate()
  const { id: routeProjectId } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const { user } = useAuth()
  const [projects, setProjects] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [boardFilter, setBoardFilter] = useState('all')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [difficultyFilter, setDifficultyFilter] = useState('all')
  const [sortBy, setSortBy] = useState('newest')
  const [onlyMine, setOnlyMine] = useState(false)
  const [page, setPage] = useState(1)
  const [totalProjects, setTotalProjects] = useState(0)
  const [menuProject, setMenuProject] = useState(null)
  const [editProject, setEditProject] = useState(null)
  const [editName, setEditName] = useState('')
  const [editDescription, setEditDescription] = useState('')
  const [previewProject, setPreviewProject] = useState(null)
  const [previewTab, setPreviewTab] = useState('circuit')
  const [copiedLink, setCopiedLink] = useState(false)
  const menuRef = useRef(null)

  const fetchProjects = (targetPage = 1, append = false) => {
    if (!append) setLoading(true)
    const params = new URLSearchParams()
    if (search.trim()) params.set('q', search.trim())
    if (boardFilter !== 'all') params.set('board', boardFilter)
    if (categoryFilter !== 'all') params.set('category', categoryFilter)
    if (difficultyFilter !== 'all') params.set('difficulty', difficultyFilter)
    params.set('sort', sortBy)
    params.set('page', String(targetPage))

    fetch(`${API_BASE}/community/projects?${params.toString()}`)
      .then((r) => r.json())
      .then((data) => {
        if (data.success) {
          setProjects((prev) => (append ? [...prev, ...data.projects] : data.projects))
          setTotalProjects(Number(data.total || data.projects.length || 0))
          setPage(targetPage)
        } else if (!append) {
          setProjects([])
          setTotalProjects(0)
        }
      })
      .catch(() => {
        if (!append) setProjects([])
      })
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    const t = setTimeout(() => fetchProjects(1, false), 180)
    return () => clearTimeout(t)
  }, [search, boardFilter, categoryFilter, difficultyFilter, sortBy])

  useEffect(() => {
    const projectId = routeProjectId || searchParams.get('project')
    if (projectId) {
      fetch(`${API_BASE}/community/project/${projectId}`)
        .then((r) => r.json())
        .then((data) => {
          if (data.success && data.project) {
            setPreviewProject(data.project)
          }
        })
        .catch(() => {})
    }
  }, [routeProjectId, searchParams])

  useEffect(() => {
    const handler = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setMenuProject(null)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const currentUserId = user?._id || user?.id
  const adminUser = getAdminUser()
  const adminToken = getAdminToken()
  const isAdmin = user?.role === 'admin' || Boolean(adminToken && adminUser)

  const canManageProject = (proj) => {
    if (!proj) return false
    if (isAdmin) return true
    return Boolean(currentUserId && proj.publishedBy === currentUserId)
  }

  const getAuthTokenForAction = () => (isAdmin && adminToken ? adminToken : getToken())

  const handleOpenInSimulator = async (proj) => {
    try {
      fetch(`${API_BASE}/community/project/${proj._id}/fork`, { method: 'POST' }).catch(() => {})
    } catch {}
    const { saveProject } = await import('../services/projectStore')
    const localId = `community_${proj._id}`
    await saveProject({
      id: localId,
      name: proj.name,
      description: proj.description || '',
      board: proj.board || 'arduino_uno',
      components: proj.components || [],
      connections: proj.connections || [],
      wires: proj.connections || [],
      code: proj.code || '',
      blocklyXml: '',
      blocklyGeneratedCode: '',
      useBlocklyCode: false,
      projectFiles: Array.isArray(proj.projectFiles) ? proj.projectFiles : [],
      openCodeTabs: Array.isArray(proj.openCodeTabs) ? proj.openCodeTabs : [],
      activeCodeFileId: proj.activeCodeFileId || '',
      thumbnail: proj.thumbnail || '',
      owner: user?.email || 'guest',
      savedAt: Date.now(),
    })
    navigate('/simulator', { state: { loadProjectId: localId } })
  }

  const handleExportProjectJson = (proj) => {
    const payload = {
      schemaVersion: 'openhw-project-v2',
      communityId: proj._id,
      name: proj.name,
      description: proj.description || '',
      author: proj.publishedByName || 'Anonymous Maker',
      exportedAt: new Date().toISOString(),
      publishedAt: proj.exportedAt || proj.createdAt || '',
      board: proj.board || 'arduino_uno',
      components: proj.components || [],
      connections: proj.connections || [],
      code: proj.code || '',
      projectFiles: proj.projectFiles || [],
      openCodeTabs: proj.openCodeTabs || [],
      activeCodeFileId: proj.activeCodeFileId || '',
      tags: proj.tags || [],
      category: proj.category || 'General',
      difficulty: proj.difficulty || 'Beginner',
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${(proj.name || 'community-example').replace(/[^a-zA-Z0-9._-]/g, '_')}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1500)
  }

  const handleLike = async (proj, e) => {
    e?.stopPropagation()
    try {
      const token = getToken()
      const headers = { 'Content-Type': 'application/json' }
      if (token) headers.Authorization = `Bearer ${token}`
      const res = await fetch(`${API_BASE}/community/project/${proj._id}/like`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      })
      const data = await res.json()
      if (data.success) {
        setProjects((prev) => prev.map((p) => (p._id === proj._id ? { ...p, likes: data.likes } : p)))
        if (previewProject?._id === proj._id) {
          setPreviewProject((prev) => (prev ? { ...prev, likes: data.likes } : prev))
        }
      }
    } catch {}
  }

  const handleReport = async (proj) => {
    try {
      const token = getToken()
      const headers = { 'Content-Type': 'application/json' }
      if (token) headers.Authorization = `Bearer ${token}`
      await fetch(`${API_BASE}/community/project/${proj._id}/report`, { method: 'POST', headers })
      window.alert('Thank you. This project has been flagged for review.')
    } catch {}
  }

  const handleEditSave = async () => {
    if (!editName.trim() || !editProject) return
    try {
      const token = getAuthTokenForAction()
      const headers = { 'Content-Type': 'application/json' }
      if (token) headers.Authorization = `Bearer ${token}`

      const res = await fetch(`${API_BASE}/community/project/${editProject._id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ name: editName.trim(), description: editDescription.trim() }),
      })
      const data = await res.json()
      if (data.success) {
        setProjects((prev) =>
          prev.map((p) => (p._id === editProject._id ? { ...p, name: editName.trim(), description: editDescription.trim() } : p))
        )
      }
    } catch {}
    setEditProject(null)
    setEditName('')
    setEditDescription('')
    setMenuProject(null)
  }

  const handleDelete = async (proj) => {
    try {
      const token = getAuthTokenForAction()
      const headers = {}
      if (token) headers.Authorization = `Bearer ${token}`

      const res = await fetch(`${API_BASE}/community/project/${proj._id}`, {
        method: 'DELETE',
        headers,
      })
      const data = await res.json()
      if (data.success) {
        setProjects((prev) => prev.filter((p) => p._id !== proj._id))
        if (previewProject?._id === proj._id) setPreviewProject(null)
      }
    } catch {}
    setMenuProject(null)
  }

  const openPreview = (proj) => {
    setPreviewTab('circuit')
    setCopiedLink(false)
    setPreviewProject(proj)
    fetch(`${API_BASE}/community/project/${proj._id}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.success && d.project) {
          setPreviewProject(d.project)
          setProjects((prev) => prev.map((p) => (p._id === proj._id ? { ...p, views: d.project.views } : p)))
        }
      })
      .catch(() => {})
  }

  return (
    <div className="explore-page">
      <div className="explore-hero">
        <button className="explore-back" onClick={() => navigate(-1)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
          Back
        </button>
        <h1 className="explore-title">Community Examples</h1>
        <p className="explore-subtitle">Discover, inspect, export, and remix circuits shared by fellow makers</p>
        <div className="explore-search">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/></svg>
          <input
            type="text"
            placeholder="Search projects, tags, or authors..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center', marginTop: 14 }}>
          <select value={boardFilter} onChange={(e) => setBoardFilter(e.target.value)} style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid var(--border, #cbd5e1)', background: 'var(--bg2, #ffffff)', color: 'var(--text, #0f172a)', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}>
            <option value="all">All Boards</option>
            <option value="arduino">Arduino</option>
            <option value="esp32">ESP32</option>
            <option value="pico">Raspberry Pi Pico</option>
            <option value="stm32">STM32</option>
          </select>
          <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid var(--border, #cbd5e1)', background: 'var(--bg2, #ffffff)', color: 'var(--text, #0f172a)', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}>
            <option value="all">All Categories</option>
            <option value="General">General</option>
            <option value="IoT">IoT</option>
            <option value="Display">Display</option>
            <option value="Sensors">Sensors</option>
            <option value="Robotics">Robotics</option>
            <option value="Audio">Audio</option>
            <option value="Beginner">Beginner</option>
          </select>
          <select value={difficultyFilter} onChange={(e) => setDifficultyFilter(e.target.value)} style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid var(--border, #cbd5e1)', background: 'var(--bg2, #ffffff)', color: 'var(--text, #0f172a)', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}>
            <option value="all">All Levels</option>
            <option value="Beginner">Beginner</option>
            <option value="Intermediate">Intermediate</option>
            <option value="Advanced">Advanced</option>
          </select>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid var(--border, #cbd5e1)', background: 'var(--bg2, #ffffff)', color: 'var(--text, #0f172a)', fontSize: 12, fontWeight: 500, cursor: 'pointer' }}>
            <option value="newest">Newest</option>
            <option value="likes">Most Liked</option>
            <option value="forks">Most Remixed</option>
            <option value="views">Most Viewed</option>
          </select>
          {currentUserId && (
            <button
              type="button"
              onClick={() => setOnlyMine((v) => !v)}
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                border: onlyMine ? '1px solid #2563eb' : '1px solid var(--border, #cbd5e1)',
                background: onlyMine ? '#2563eb' : 'var(--bg2, #ffffff)',
                color: onlyMine ? '#ffffff' : 'var(--text, #0f172a)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              My Published
            </button>
          )}
        </div>
      </div>

      <div className="explore-grid">
        {loading ? (
          Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="explore-card-skeleton">
              <div className="explore-card-skeleton__img" />
              <div className="explore-card-skeleton__body">
                <div className="explore-card-skeleton__line" />
                <div className="explore-card-skeleton__line explore-card-skeleton__line--short" />
              </div>
            </div>
          ))
        ) : (onlyMine ? projects.filter((p) => p.publishedBy === currentUserId) : projects).length === 0 ? (
          <div className="explore-empty">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 3v18"/></svg>
            <p>{onlyMine ? 'You have not published any community examples yet.' : (search ? 'No projects match your filters' : 'No projects published yet. Be the first to share from the Simulator!')}</p>
          </div>
        ) : (
          (onlyMine ? projects.filter((p) => p.publishedBy === currentUserId) : projects).map((proj) => {
            const isOwn = canManageProject(proj)
            return (
              <div key={proj._id} className="explore-card" onClick={() => openPreview(proj)}>
                <div className="explore-card__img-wrap">
                  {proj.thumbnail ? (
                    <img src={proj.thumbnail} alt={proj.name} className="explore-card__img" style={{ objectFit: 'contain', background: 'var(--bg3, #f8fafc)' }} />
                  ) : (
                    <CircuitJsonPreview
                      components={proj.components}
                      connections={proj.connections}
                      cacheKey={`${proj._id}_${proj.updatedAt || ''}`}
                    />
                  )}
                  <div className="explore-card__board-badge">{BOARD_ICONS[proj.board] || 'B'}</div>
                  {isOwn && (
                    <button
                      className="explore-card__menu-btn"
                      onClick={(e) => { e.stopPropagation(); setMenuProject(menuProject?._id === proj._id ? null : proj) }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
                    </button>
                  )}
                  {menuProject?._id === proj._id && (
                    <div className="explore-card__menu" ref={menuRef} onClick={(e) => e.stopPropagation()}>
                      <button
                        className="explore-card__menu-item"
                        onClick={() => {
                          setEditProject(proj);
                          setEditName(proj.name);
                          setEditDescription(proj.description || '');
                          setMenuProject(null);
                        }}
                      >
                        Edit details
                      </button>
                      <button
                        className="explore-card__menu-item explore-card__menu-item--danger"
                        onClick={() => { if (window.confirm('Delete this project from community?')) handleDelete(proj) }}
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </div>
                <div className="explore-card__body">
                  <h3 className="explore-card__title">{proj.name}</h3>
                  {proj.description && (
                    <p style={{ margin: '4px 0 6px', fontSize: 12, color: 'var(--text2, #64748b)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                      {proj.description}
                    </p>
                  )}
                  <div className="explore-card__meta">
                    <span className="explore-card__board">{getBoardLabel(proj.board)}</span>
                    <span className="explore-card__dot">&middot;</span>
                    <span className="explore-card__count">{proj.components?.length || 0} parts</span>
                    {proj.category && (
                      <>
                        <span className="explore-card__dot">&middot;</span>
                        <span>{proj.category}</span>
                      </>
                    )}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
                    <div className="explore-card__author" style={{ marginTop: 0 }}>
                      {proj.publishedByName || 'OpenHW User'}
                    </div>
                    <div style={{ display: 'flex', gap: 10, fontSize: 11, color: 'var(--text3, #64748b)' }}>
                      <button
                        type="button"
                        onClick={(e) => handleLike(proj, e)}
                        style={{ background: 'transparent', border: 'none', color: 'var(--text2, #475569)', cursor: 'pointer', padding: 0, fontSize: 11 }}
                      >
                        ♥ {proj.likes || 0}
                      </button>
                      <span>⑂ {proj.forksCount || 0}</span>
                    </div>
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>

      {!loading && !onlyMine && projects.length < totalProjects && (
        <div style={{ display: 'flex', justifyContent: 'center', margin: '24px 0' }}>
          <button
            type="button"
            onClick={() => fetchProjects(page + 1, true)}
            style={{
              padding: '9px 20px',
              borderRadius: 8,
              border: '1px solid var(--border, #cbd5e1)',
              background: 'var(--bg2, #ffffff)',
              color: 'var(--text, #0f172a)',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Load More ({projects.length} / {totalProjects})
          </button>
        </div>
      )}

      {previewProject && (
        <div
          className="explore-modal-overlay"
          onClick={() => {
            setPreviewProject(null)
            if (routeProjectId) {
              navigate('/explore')
            } else if (searchParams.has('project')) {
              searchParams.delete('project')
              setSearchParams(searchParams)
            }
          }}
        >
          <div
            className="explore-modal"
            style={{ maxWidth: 640, width: '92%' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div>
                <h3 className="explore-modal__title" style={{ marginBottom: 4 }}>{previewProject.name}</h3>
                <div style={{ fontSize: 12, color: 'var(--text2, #64748b)' }}>
                  By <strong>{previewProject.publishedByName || 'OpenHW User'}</strong>
                  {' · '}{getBoardLabel(previewProject.board)}
                  {' · '}{previewProject.category || 'General'}
                  {' · '}{previewProject.difficulty || 'Beginner'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPreviewProject(null)
                  if (routeProjectId) navigate('/explore')
                }}
                style={{ background: 'transparent', border: 'none', color: 'var(--text3, #64748b)', fontSize: 20, cursor: 'pointer' }}
              >
                ×
              </button>
            </div>

            <div style={{ display: 'flex', gap: 6, marginTop: 12, marginBottom: 8 }}>
              {['circuit', 'code', 'parts'].map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setPreviewTab(tab)}
                  style={{
                    padding: '5px 12px',
                    borderRadius: 6,
                    border: previewTab === tab ? '1px solid #2563eb' : '1px solid var(--border, #cbd5e1)',
                    background: previewTab === tab ? '#2563eb' : 'transparent',
                    color: previewTab === tab ? '#ffffff' : 'var(--text2, #475569)',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    textTransform: 'capitalize',
                  }}
                >
                  {tab === 'parts' ? `Parts (${previewProject.components?.length || 0})` : tab}
                </button>
              ))}
            </div>

            {previewTab === 'circuit' && (
              <div style={{ margin: '8px 0 12px', borderRadius: 10, overflow: 'hidden', border: '1px solid var(--border, #e2e8f0)', height: 220, background: 'var(--bg3, #f8fafc)' }}>
                {previewProject.thumbnail ? (
                  <img src={previewProject.thumbnail} alt={previewProject.name} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                ) : (
                  <CircuitJsonPreview
                    components={previewProject.components}
                    connections={previewProject.connections}
                    cacheKey={`${previewProject._id}_${previewProject.updatedAt || ''}`}
                  />
                )}
              </div>
            )}

            {previewTab === 'code' && (
              <pre style={{ margin: '8px 0 12px', padding: 12, borderRadius: 10, border: '1px solid var(--border, #e2e8f0)', background: '#0f172a', color: '#e2e8f0', fontSize: 11, lineHeight: 1.5, maxHeight: 220, overflow: 'auto', fontFamily: 'monospace' }}>
                {previewProject.code || previewProject.projectFiles?.find((f) => f.kind === 'code')?.content || '// No code'}
              </pre>
            )}

            {previewTab === 'parts' && (
              <div style={{ margin: '8px 0 12px', padding: 10, borderRadius: 10, border: '1px solid var(--border, #e2e8f0)', background: 'var(--bg3, #f8fafc)', maxHeight: 220, overflow: 'auto', fontSize: 12, color: 'var(--text, #0f172a)' }}>
                {(previewProject.components || []).length === 0 ? (
                  <span>No components</span>
                ) : (
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {(previewProject.components || []).map((c, idx) => (
                      <li key={c.id || idx} style={{ marginBottom: 4 }}>
                        <strong>{c.label || c.type}</strong> <span style={{ color: 'var(--text3, #64748b)' }}>({c.type})</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {previewProject.description && (
              <p style={{ margin: '12px 0', fontSize: 13, lineHeight: 1.5, color: 'var(--text, #1e293b)' }}>
                {previewProject.description}
              </p>
            )}

            {Array.isArray(previewProject.tags) && previewProject.tags.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                {previewProject.tags.map((tag) => (
                  <span key={tag} style={{ fontSize: 11, padding: '2px 8px', borderRadius: 999, background: 'rgba(37,99,235,0.12)', color: '#2563eb' }}>
                    #{tag}
                  </span>
                ))}
              </div>
            )}

            <div style={{ fontSize: 11, color: 'var(--text3, #64748b)', marginBottom: 12 }}>
              Published: {new Date(previewProject.exportedAt || previewProject.createdAt).toLocaleString()}
              {' · '}{previewProject.views || 0} views
              {' · '}{previewProject.likes || 0} likes
              {' · '}{previewProject.forksCount || 0} remixes
            </div>

            <div className="explore-modal__actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button className="explore-modal__btn explore-modal__btn--cancel" onClick={(e) => handleLike(previewProject, e)}>
                  ♥ Like ({previewProject.likes || 0})
                </button>
                <button className="explore-modal__btn explore-modal__btn--cancel" onClick={() => handleExportProjectJson(previewProject)}>
                  Export JSON
                </button>
                <button
                  className="explore-modal__btn explore-modal__btn--cancel"
                  onClick={() => {
                    const link = `${window.location.origin}/community/${previewProject._id}`;
                    navigator.clipboard?.writeText(link);
                    setCopiedLink(true);
                    setTimeout(() => setCopiedLink(false), 2000);
                  }}
                >
                  {copiedLink ? 'Copied!' : 'Copy Link'}
                </button>
                <button className="explore-modal__btn explore-modal__btn--cancel" onClick={() => handleReport(previewProject)}>
                  Report
                </button>
                {canManageProject(previewProject) && (
                  <button
                    className="explore-modal__btn"
                    style={{ background: '#dc2626', color: '#fff', border: 'none' }}
                    onClick={() => {
                      if (window.confirm('Delete this project from community?')) {
                        handleDelete(previewProject)
                      }
                    }}
                  >
                    Delete
                  </button>
                )}
              </div>
              <button className="explore-modal__btn explore-modal__btn--save" onClick={() => handleOpenInSimulator(previewProject)}>
                Open & Run in Simulator
              </button>
            </div>
          </div>
        </div>
      )}

      {editProject && (
        <div className="explore-modal-overlay" onClick={() => { setEditProject(null); setEditName(''); setEditDescription('') }}>
          <div className="explore-modal" onClick={(e) => e.stopPropagation()}>
            <h3 className="explore-modal__title">Edit community example</h3>
            <input
              className="explore-modal__input"
              type="text"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              placeholder="Project title"
              autoFocus
            />
            <textarea
              className="explore-modal__input"
              rows={3}
              style={{ marginTop: 10, resize: 'vertical' }}
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              placeholder="Description..."
            />
            <div className="explore-modal__actions">
              <button className="explore-modal__btn explore-modal__btn--cancel" onClick={() => { setEditProject(null); setEditName(''); setEditDescription('') }}>Cancel</button>
              <button className="explore-modal__btn explore-modal__btn--save" onClick={handleEditSave}>Save</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
