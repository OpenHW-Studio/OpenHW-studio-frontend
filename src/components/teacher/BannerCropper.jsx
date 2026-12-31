import { useEffect, useRef, useState } from 'react'
import { Check, Move, ZoomIn, X } from 'lucide-react'

const CROP_WIDTH = 1200
const CROP_HEIGHT = 400 // 3:1 banner aspect ratio matching .roster-card__banner

export default function BannerCropper({ file, onConfirm, onCancel, uploading }) {
  const [imageUrl, setImageUrl] = useState('')
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 })
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [isDragging, setIsDragging] = useState(false)
  const dragStartRef = useRef({ x: 0, y: 0, offsetX: 0, offsetY: 0 })
  const viewportRef = useRef(null)
  const imgRef = useRef(null)

  useEffect(() => {
    if (!file) return
    const url = URL.createObjectURL(file)
    setImageUrl(url)
    setZoom(1)
    setOffset({ x: 0, y: 0 })
    return () => URL.revokeObjectURL(url)
  }, [file])

  const clampOffset = (nextX, nextY, currentZoom = zoom) => {
    const viewport = viewportRef.current
    if (!viewport || !naturalSize.width || !naturalSize.height) return { x: nextX, y: nextY }

    const vw = viewport.clientWidth
    const vh = viewport.clientHeight
    const baseScale = Math.max(vw / naturalSize.width, vh / naturalSize.height)
    const renderedW = naturalSize.width * baseScale * currentZoom
    const renderedH = naturalSize.height * baseScale * currentZoom

    const maxX = Math.max(0, (renderedW - vw) / 2)
    const maxY = Math.max(0, (renderedH - vh) / 2)

    return {
      x: Math.min(maxX, Math.max(-maxX, nextX)),
      y: Math.min(maxY, Math.max(-maxY, nextY)),
    }
  }

  const handlePointerDown = (e) => {
    e.preventDefault()
    setIsDragging(true)
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      offsetX: offset.x,
      offsetY: offset.y,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e) => {
    if (!isDragging) return
    const dx = e.clientX - dragStartRef.current.x
    const dy = e.clientY - dragStartRef.current.y
    setOffset(clampOffset(dragStartRef.current.offsetX + dx, dragStartRef.current.offsetY + dy))
  }

  const handlePointerUp = (e) => {
    if (!isDragging) return
    setIsDragging(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  const handleZoomChange = (e) => {
    const nextZoom = parseFloat(e.target.value)
    setZoom(nextZoom)
    setOffset((prev) => clampOffset(prev.x, prev.y, nextZoom))
  }

  const handleApply = () => {
    const viewport = viewportRef.current
    const img = imgRef.current
    if (!viewport || !img || !naturalSize.width) return

    const vw = viewport.clientWidth
    const vh = viewport.clientHeight
    const baseScale = Math.max(vw / naturalSize.width, vh / naturalSize.height)
    const totalScale = baseScale * zoom

    const renderedW = naturalSize.width * totalScale
    const renderedH = naturalSize.height * totalScale

    const imgLeftInViewport = (vw - renderedW) / 2 + offset.x
    const imgTopInViewport = (vh - renderedH) / 2 + offset.y

    const sx = Math.max(0, -imgLeftInViewport / totalScale)
    const sy = Math.max(0, -imgTopInViewport / totalScale)
    const sWidth = Math.min(naturalSize.width - sx, vw / totalScale)
    const sHeight = Math.min(naturalSize.height - sy, vh / totalScale)

    const canvas = document.createElement('canvas')
    canvas.width = CROP_WIDTH
    canvas.height = CROP_HEIGHT
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, CROP_WIDTH, CROP_HEIGHT)

    canvas.toBlob(
      (blob) => {
        if (!blob) return
        const croppedFile = new File([blob], file.name.replace(/\.[^.]+$/, '') + '-banner.jpg', {
          type: 'image/jpeg',
        })
        onConfirm(croppedFile)
      },
      'image/jpeg',
      0.92
    )
  }

  return (
    <div className="banner-cropper">
      <div className="banner-cropper__notice">
        <Move size={15} />
        <span>
          <strong>Visible Banner Area:</strong> Only the framed 3:1 region below will appear on your class card. Drag to reposition or zoom.
        </span>
      </div>

      <div
        ref={viewportRef}
        className={`banner-cropper__viewport ${isDragging ? 'is-dragging' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        {imageUrl && (
          <img
            ref={imgRef}
            src={imageUrl}
            alt="Crop preview"
            draggable={false}
            onLoad={(e) => setNaturalSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
            style={{
              transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px)) scale(${zoom})`,
              width: naturalSize.width && naturalSize.height && naturalSize.width / naturalSize.height > 3 ? 'auto' : '100%',
              height: naturalSize.width && naturalSize.height && naturalSize.width / naturalSize.height > 3 ? '100%' : 'auto',
            }}
          />
        )}
        <div className="banner-cropper__guides" aria-hidden="true">
          <span className="banner-cropper__guide-label">Visible Card Banner</span>
        </div>
      </div>

      <div className="banner-cropper__controls">
        <label className="banner-cropper__zoom">
          <ZoomIn size={15} />
          <input
            type="range"
            min="1"
            max="2.5"
            step="0.05"
            value={zoom}
            onChange={handleZoomChange}
            aria-label="Zoom banner image"
          />
          <span>{Math.round(zoom * 100)}%</span>
        </label>

        <div className="banner-cropper__actions">
          <button type="button" className="teacher-button teacher-button--ghost" onClick={onCancel} disabled={uploading}>
            <X size={14} /> Cancel
          </button>
          <button type="button" className="teacher-button teacher-button--primary" onClick={handleApply} disabled={uploading}>
            <Check size={14} /> {uploading ? 'Uploading...' : 'Apply Crop'}
          </button>
        </div>
      </div>
    </div>
  )
}
