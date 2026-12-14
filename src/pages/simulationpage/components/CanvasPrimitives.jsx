import React, { useCallback, useMemo, useSyncExternalStore } from 'react';
import { buildWirePath, getWirePoints } from '../wireUtils';

const samePoint = (prev, next) => (
  prev === next || (
    !!prev &&
    !!next &&
    prev.x === next.x &&
    prev.y === next.y &&
    !!prev.isFallback === !!next.isFallback
  )
);

const canvasWirePropsEqual = (prev, next) => (
  prev.wire === next.wire &&
  samePoint(prev.p1, next.p1) &&
  samePoint(prev.p2, next.p2) &&
  samePoint(prev.e1, next.e1) &&
  samePoint(prev.e2, next.e2) &&
  prev.isSelected === next.isSelected &&
  prev.wirepointsEnabled === next.wirepointsEnabled &&
  prev.offset === next.offset &&
  prev.wiresAlwaysOnTop === next.wiresAlwaysOnTop &&
  prev.isDragging === next.isDragging &&
  prev.isGhost === next.isGhost
);

const getGlowColor = (color) => {
  if (!color) return color;
  const c = color.toLowerCase();
  if (c === 'black' || c === '#000' || c === '#000000' || c === '#111' || c === '#111111' || c === '#222' || c === '#222222' || c.startsWith('rgb(0') || c === 'brown') {
    return 'rgba(255, 255, 255, 1)';
  }
  if (c.startsWith('#')) {
    const hex = c.replace('#', '');
    let r, g, b;
    if (hex.length === 3) {
      r = parseInt(hex[0]+hex[0], 16);
      g = parseInt(hex[1]+hex[1], 16);
      b = parseInt(hex[2]+hex[2], 16);
    } else if (hex.length === 6) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    }
    if (r !== undefined && g !== undefined && b !== undefined) {
      const luminance = (0.299 * r + 0.587 * g + 0.114 * b);
      if (luminance < 60) return 'rgba(255, 255, 255, 1)';
    }
  }
  return color;
};

export const CanvasWire = React.memo(({ wire, p1, p2, e1, e2, isSelected, onSelect, onMouseDownSegment, wirepointsEnabled, offset = 0, wiresAlwaysOnTop = false, isDragging = false }) => {
  const wirePath = useMemo(() => {
    try {
      return buildWirePath(p1, e1, e2, p2, wire.waypoints, wire.path, offset, wire.routingInstructions);
    } catch (e) {
      return '';
    }
  }, [p1, e1, e2, p2, wire.waypoints, wire.path, offset, wire.routingInstructions]);
  const isOrphaned = p1?.isFallback || p2?.isFallback;

  // Logic:
  // - If forced to top: non-selected wires use 0.6 opacity/1.5px (Feedback)
  // - If at bottom: non-selected wires use 1.0 opacity/2.0px (Normal)
  const useFeedback = wiresAlwaysOnTop && !isSelected;
  const strokeColor = isSelected ? 'var(--orange)' : (isOrphaned ? '#f59e0b' : (wire.isNew ? '#38bdf8' : wire.color));
  const glowColor = getGlowColor(strokeColor);

  // Safely compute wire points for handles
  const wirePointsForHandles = useMemo(() => {
    if (!isSelected) return [];
    try {
      const pts = getWirePoints(p1, e1, e2, p2, wire.waypoints, offset);
      return Array.isArray(pts) ? pts.filter(pt => pt && typeof pt.x === 'number' && typeof pt.y === 'number' && isFinite(pt.x) && isFinite(pt.y)) : [];
    } catch (e) {
      return [];
    }
  }, [isSelected, p1, e1, e2, p2, wire.waypoints, offset]);

  return (
    <g style={{ cursor: 'pointer' }} onClick={onSelect} onDoubleClick={e => e.stopPropagation()}>
      <path id={`wire-path-hit-${wire.id}`} className="canvas-wire-hit-area" d={wirePath} stroke="transparent" strokeWidth={16} fill="none" style={{ pointerEvents: 'stroke' }} />
      <path id={`wire-path-ui-${wire.id}`} d={wirePath}
        stroke={strokeColor}
        strokeWidth={isSelected ? 2.5 : (useFeedback ? 1.8 : 2.0)}
        fill="none"
        strokeDasharray={isSelected || wire.isNew || isOrphaned ? "6 4" : "none"}
        strokeLinecap="round"
        opacity={useFeedback ? 0.75 : 1.0}
        style={{ 
          animation: (wire.isNew || isOrphaned) ? 'autofixWirePulse 1.5s infinite linear' : 'none',
          // Glow is theme-driven by --wire-glow (set on <html>), so toggling
          // the theme never has to re-render the wire tree in React.
          color: glowColor,
          filter: 'var(--wire-glow)'
        }}
      />
      <circle id={`wire-circ-from-${wire.id}`} cx={p1.x} cy={p1.y} r={isSelected ? 3 : 2} fill={strokeColor} opacity={useFeedback ? 0.8 : 1} />
      <circle id={`wire-circ-to-${wire.id}`} cx={p2.x} cy={p2.y} r={isSelected ? 3 : 2} fill={strokeColor} opacity={useFeedback ? 0.8 : 1} />
      {isSelected && wirePointsForHandles.reduce((acc, pt, i, arr) => {
        // Waypoint Handles (Corners)
        if (i > 0 && i < arr.length - 1) {
          acc.push(
            <circle key={`wp-${i}`} cx={pt.x} cy={pt.y} r={isSelected ? 5 : 3}
              fill={isSelected ? 'var(--canvas-handle)' : 'var(--canvas-handle-muted)'}
              stroke={isSelected ? 'var(--orange)' : wire.color} strokeWidth={1.5}
              opacity={isSelected ? 1 : 0.4}
              style={{ pointerEvents: 'all', cursor: 'move' }}
              onMouseDown={ev => {
                ev.stopPropagation();
                if (onMouseDownSegment) onMouseDownSegment(ev, wire, i, null, arr, 'waypoint');
              }}
              onClick={ev => ev.stopPropagation()}
            />
          );
        }

        // Segment Handles (Middles)
        if (i < arr.length - 1) {
          const a = arr[i], b = arr[i + 1];
          if (a && b) {
            const segLen = Math.hypot(b.x - a.x, b.y - a.y);
            if (segLen >= 20 && isFinite(segLen)) {
              const isHoriz = Math.abs(b.y - a.y) < 1;
              const midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2;
              acc.push(
                <circle key={`sh-${i}`} cx={midX} cy={midY} r={isSelected ? 6 : 4}
                  fill={isSelected ? 'var(--canvas-handle)' : 'var(--canvas-handle-muted)'}
                  stroke={isSelected ? 'var(--orange)' : wire.color} strokeWidth={1.5}
                  opacity={isSelected ? 1 : 0.55}
                  style={{ pointerEvents: 'all', cursor: isHoriz ? 'ns-resize' : 'ew-resize' }}
                  title={isHoriz ? 'Drag up/down to route' : 'Drag left/right to route'}
                  onMouseDown={ev => onMouseDownSegment(ev, wire, i, isHoriz, arr, 'segment')}
                  onClick={ev => ev.stopPropagation()}
                />
              );
            }
          }
        }
        return acc;
      }, [])}
    </g>
  );
}, canvasWirePropsEqual);

const areCanvasComponentPropsEqual = (prev, next) => (
  prev.comp === next.comp &&
  prev.isSelected === next.isSelected &&
  prev.hasError === next.hasError &&
  prev.getComponentStateAttrs === next.getComponentStateAttrs &&
  prev.COMPONENT_REGISTRY === next.COMPONENT_REGISTRY &&
  prev.getLiveOopStateSnapshot === next.getLiveOopStateSnapshot &&
  prev.subscribeLiveOopState === next.subscribeLiveOopState
);

export const CanvasComponent = React.memo(({ comp, isSelected, hasError, onMouseDown, onPointerDown, onClick, getComponentStateAttrs, COMPONENT_REGISTRY, getLiveOopStateSnapshot, subscribeLiveOopState }) => {
  const liveState = useSyncExternalStore(
    useCallback((onStoreChange) => subscribeLiveOopState(comp.id, onStoreChange), [comp.id, subscribeLiveOopState]),
    useCallback(() => getLiveOopStateSnapshot(comp.id), [comp.id, getLiveOopStateSnapshot]),
    useCallback(() => getLiveOopStateSnapshot(comp.id), [comp.id, getLiveOopStateSnapshot])
  );

  const getBounds = () => {
    const reg = COMPONENT_REGISTRY[comp.type];
    if (!reg) return { x: 0, y: 0, w: comp.w, h: comp.h };
    if (typeof reg.BOUNDS === 'function') return reg.BOUNDS(getComponentStateAttrs(comp));
    return reg.BOUNDS || { x: 0, y: 0, w: comp.w, h: comp.h };
  };
  // Component shells may ship a partial BOUNDS object (missing x/y or a
  // function fed undefined attrs). React logs `NaN is an invalid value for
  // top` and the hit area disappears — normalise before any style use.
  const rawBounds = getBounds() || {};
  const b = {
    x: Number.isFinite(rawBounds.x) ? rawBounds.x : 0,
    y: Number.isFinite(rawBounds.y) ? rawBounds.y : 0,
    w: Number.isFinite(rawBounds.w) ? rawBounds.w : (Number.isFinite(comp.w) ? comp.w : 0),
    h: Number.isFinite(rawBounds.h) ? rawBounds.h : (Number.isFinite(comp.h) ? comp.h : 0),
  };

  const attrs = getComponentStateAttrs(comp, liveState);
  const isOverloaded = attrs.glow === true || attrs.isOverloaded === true;

  return (
    <React.Fragment>
      {isOverloaded && (
        <div
          className="overload-glow"
          style={{
            position: 'absolute',
            left: comp.x + b.x - 10, top: comp.y + b.y - 10,
            width: b.w + 20, height: b.h + 20,
            borderRadius: '50%',
            background: 'radial-gradient(circle, rgba(239,68,68,0.5) 0%, transparent 70%)',
            pointerEvents: 'none',
            zIndex: 1,
          }}
        />
      )}
      <div
        id={`comp-hit-${comp.id}`}
        style={{
          position: 'absolute',
          left: 0, top: 0,
          width: comp.w, height: comp.h,
          zIndex: isSelected ? 4 : 2,
          userSelect: 'none',
          pointerEvents: 'none',
          transform: comp.rotation ? `rotate(${comp.rotation}deg)` : undefined,
          transformOrigin: 'center center',
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: b.x, top: b.y,
            width: b.w, height: b.h,
            cursor: 'move',
            pointerEvents: 'auto',
            zIndex: 0,
          }}
          onMouseDown={onMouseDown}
          onPointerDown={onPointerDown}
          onClick={onClick}
          onDoubleClick={e => e.stopPropagation()}
        />

        {/* Autofix preview panel intentionally rendered at page level (not per-component) */}
        {isSelected && (
          <div style={{
            position: 'absolute',
            left: b.x - 6, top: b.y - 6,
            width: b.w + 12, height: b.h + 12,
            borderRadius: 8,
            border: '2px solid var(--accent)',
            boxShadow: '0 0 16px var(--glow)',
            pointerEvents: 'none', zIndex: 10,
          }} />
        )}
        {hasError && (
          <div
            className="safety-pulse"
            style={{
              position: 'absolute',
              left: b.x - 8, top: b.y - 8,
              width: b.w + 16, height: b.h + 16,
              borderRadius: 12,
              border: '2px solid #ef4444',
              boxShadow: '0 0 20px rgba(239,68,68,0.6)',
              pointerEvents: 'none', zIndex: 9,
              background: 'rgba(239,68,68,0.05)',
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'flex-end',
              padding: '4px'
            }}
          >
            <div style={{
              background: '#ef4444',
              borderRadius: '50%',
              width: '18px', height: '18px',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: 'white', fontSize: '12px', fontWeight: 'bold',
              boxShadow: '0 0 8px rgba(239,68,68,0.8)',
              transform: 'translate(4px, -4px)'
            }}>!</div>
          </div>
        )}
      </div>
    </React.Fragment>
  );
}, areCanvasComponentPropsEqual);
