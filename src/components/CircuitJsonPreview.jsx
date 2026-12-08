import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  COMPONENT_REGISTRY,
  LOCAL_PIN_DEFS,
  ensureEmulatorRegistry,
} from '../pages/simulationpage/utils/componentRegistry';
import { buildWirePath } from '../pages/simulationpage/wireUtils';

const noop = () => {};
const sceneCache = new Map();
const MAX_SCENE_CACHE = 100;

function resolvePinPos(comp, pinId) {
  if (!comp) return null;
  const reg = COMPONENT_REGISTRY[comp.type];
  const pins = comp.pins || LOCAL_PIN_DEFS[comp.type] || reg?.manifest?.pins || [];
  const pin = pins.find((p) => p.id === pinId);
  if (!pin) {
    return { x: Number(comp.x || 0) + Number(comp.w || 60) / 2, y: Number(comp.y || 0) + Number(comp.h || 40) / 2 };
  }
  const rot = Number(comp.rotation || 0);
  const w = Number(comp.w || reg?.BOUNDS?.w || 60);
  const h = Number(comp.h || reg?.BOUNDS?.h || 40);
  let px = Number(pin.x || 0);
  let py = Number(pin.y || 0);
  if (rot) {
    const rad = (rot * Math.PI) / 180;
    const cx = w / 2;
    const cy = h / 2;
    const dx = px - cx;
    const dy = py - cy;
    px = cx + dx * Math.cos(rad) - dy * Math.sin(rad);
    py = cy + dx * Math.sin(rad) + dy * Math.cos(rad);
  }
  return { x: Number(comp.x || 0) + px, y: Number(comp.y || 0) + py };
}

/**
 * Renders a live, non-interactive circuit preview directly from JSON
 * (`components` + `connections`) using the real @openhw/emulator UIs and wire router.
 */
function CircuitJsonPreview({ components = [], connections = [], height = '100%', cacheKey = '' }) {
  const [registryReady, setRegistryReady] = useState(() => Object.keys(COMPONENT_REGISTRY).length > 0);
  const containerRef = useRef(null);
  const [inView, setInView] = useState(false);
  const [boxSize, setBoxSize] = useState({ width: 320, height: 180 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el || inView) return;
    if (typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin: '200px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [inView]);

  useEffect(() => {
    if (!inView) return;
    let cancelled = false;
    if (!registryReady) {
      ensureEmulatorRegistry()
        .then(() => {
          if (!cancelled) setRegistryReady(true);
        })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [inView, registryReady]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBoxSize({ width: rect.width, height: rect.height });
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scene = useMemo(() => {
    if (!inView) return null;
    if (cacheKey && registryReady && sceneCache.has(cacheKey)) {
      return sceneCache.get(cacheKey);
    }
    const comps = Array.isArray(components) ? components : [];
    const wires = Array.isArray(connections) ? connections : [];
    if (comps.length === 0) return null;

    const compMap = new Map(comps.map((c) => [c.id, c]));
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    comps.forEach((c) => {
      const reg = COMPONENT_REGISTRY[c.type];
      const bounds = typeof reg?.BOUNDS === 'function'
        ? reg.BOUNDS(c.attrs || {})
        : reg?.BOUNDS || { x: 0, y: 0, w: c.w || 80, h: c.h || 60 };
      const x = Number(c.x || 0);
      const y = Number(c.y || 0);
      const bx = Number(bounds.x || 0);
      const by = Number(bounds.y || 0);
      const bw = Number(c.w || bounds.w || 80);
      const bh = Number(c.h || bounds.h || 60);
      minX = Math.min(minX, x + bx);
      minY = Math.min(minY, y + by);
      maxX = Math.max(maxX, x + bx + bw);
      maxY = Math.max(maxY, y + by + bh + 20);
    });

    const wireItems = wires
      .filter((w) => !w?.isHidden)
      .map((w, idx) => {
        const [fromId, ...fromRest] = String(w?.from || '').split(':');
        const [toId, ...toRest] = String(w?.to || '').split(':');
        const p1 = resolvePinPos(compMap.get(fromId), fromRest.join(':'));
        const p2 = resolvePinPos(compMap.get(toId), toRest.join(':'));
        if (!p1 || !p2) return null;
        minX = Math.min(minX, p1.x, p2.x);
        minY = Math.min(minY, p1.y, p2.y);
        maxX = Math.max(maxX, p1.x, p2.x);
        maxY = Math.max(maxY, p1.y, p2.y);
        if (Array.isArray(w.waypoints)) {
          for (const wp of w.waypoints) {
            if (Number.isFinite(Number(wp?.x)) && Number.isFinite(Number(wp?.y))) {
              minX = Math.min(minX, Number(wp.x));
              minY = Math.min(minY, Number(wp.y));
              maxX = Math.max(maxX, Number(wp.x));
              maxY = Math.max(maxY, Number(wp.y));
            }
          }
        }
        let d = '';
        try {
          d = buildWirePath(p1, p1, p2, p2, w.waypoints, w.path, w.offset || 0, w.routingInstructions);
        } catch {
          d = `M ${p1.x} ${p1.y} L ${p2.x} ${p2.y}`;
        }
        return {
          id: w.id || `w_${idx}`,
          d,
          color: w.color || '#22c55e',
        };
      })
      .filter(Boolean);

    if (!Number.isFinite(minX)) {
      minX = 0; minY = 0; maxX = 400; maxY = 300;
    }
    const pad = 28;
    minX -= pad;
    minY -= pad;
    maxX += pad;
    maxY += pad;

    const result = {
      comps,
      wireItems,
      minX,
      minY,
      worldW: Math.max(120, maxX - minX),
      worldH: Math.max(90, maxY - minY),
    };
    if (cacheKey && registryReady) {
      if (sceneCache.size >= MAX_SCENE_CACHE) {
        const oldestKey = sceneCache.keys().next().value;
        if (oldestKey !== undefined) sceneCache.delete(oldestKey);
      }
      sceneCache.set(cacheKey, result);
    }
    return result;
  }, [components, connections, registryReady, inView, cacheKey]);

  if (!inView || !scene) {
    return (
      <div
        ref={containerRef}
        style={{
          width: '100%',
          height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#f1f5f9',
          color: '#64748b',
          fontSize: 12,
        }}
      >
        {inView ? 'Empty circuit' : ''}
      </div>
    );
  }

  const scale = Math.min(boxSize.width / scene.worldW, boxSize.height / scene.worldH);
  const offsetX = (boxSize.width - scene.worldW * scale) / 2;
  const offsetY = (boxSize.height - scene.worldH * scale) / 2;

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        height,
        overflow: 'hidden',
        backgroundColor: '#f8fafc',
        backgroundImage:
          'linear-gradient(to right, rgba(148,163,184,0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.16) 1px, transparent 1px)',
        backgroundSize: '16px 16px',
        pointerEvents: 'none',
        userSelect: 'none',
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: offsetX,
          top: offsetY,
          width: scene.worldW,
          height: scene.worldH,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
        }}
      >
        <div
          style={{
            position: 'relative',
            width: scene.worldW,
            height: scene.worldH,
            transform: `translate(${-scene.minX}px, ${-scene.minY}px)`,
          }}
        >
          {scene.comps.map((comp) => {
            const reg = COMPONENT_REGISTRY[comp.type];
            const w = Number(comp.w || reg?.BOUNDS?.w || 80);
            const h = Number(comp.h || reg?.BOUNDS?.h || 60);
            return (
              <div
                key={comp.id}
                style={{
                  position: 'absolute',
                  left: Number(comp.x || 0),
                  top: Number(comp.y || 0),
                  width: w,
                  height: h,
                  transform: comp.rotation ? `rotate(${comp.rotation}deg)` : undefined,
                  transformOrigin: 'center center',
                }}
              >
                {reg?.UI ? (
                  React.createElement(reg.UI, {
                    state: {},
                    attrs: comp.attrs || {},
                    isRunning: false,
                    comp,
                    updateComponentAttr: noop,
                  })
                ) : (
                  <div style={{ width: '100%', height: '100%', borderRadius: 6, background: '#1e293b', border: '1px solid #475569', color: '#e2e8f0', fontSize: 10, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    {comp.label || comp.type}
                  </div>
                )}
              </div>
            );
          })}

          <svg
            width={scene.worldW}
            height={scene.worldH}
            viewBox={`${scene.minX} ${scene.minY} ${scene.worldW} ${scene.worldH}`}
            style={{
              position: 'absolute',
              left: scene.minX,
              top: scene.minY,
              overflow: 'visible',
              pointerEvents: 'none',
            }}
          >
            {scene.wireItems.map((w) => (
              <path
                key={w.id}
                d={w.d}
                fill="none"
                stroke={w.color}
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
          </svg>
        </div>
      </div>
    </div>
  );
}

export default React.memo(CircuitJsonPreview);
