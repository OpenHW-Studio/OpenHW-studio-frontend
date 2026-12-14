import { useEffect, useRef, useCallback } from 'react';

const AUTOWIRE_IDLE_MS = 60 * 1000;

export function useAutowiring() {
  const workerRef = useRef<Worker | null>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resolversRef = useRef<Map<string, (val: any) => void>>(new Map());

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current !== null) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const scheduleIdleRelease = useCallback(() => {
    clearIdleTimer();
    if (!workerRef.current || resolversRef.current.size > 0) return;
    idleTimerRef.current = setTimeout(() => {
      idleTimerRef.current = null;
      if (!workerRef.current || resolversRef.current.size > 0) return;
      workerRef.current.terminate();
      workerRef.current = null;
    }, AUTOWIRE_IDLE_MS);
  }, [clearIdleTimer]);

  const ensureWorker = useCallback(() => {
    if (workerRef.current) return workerRef.current;
    const worker = new Worker(new URL('../workers/autowiring.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const { type, payload } = e.data;
      if (type === 'AUTONOMOUS_RESULT') {
        const resolve = resolversRef.current.get('autonomous');
        if (resolve) {
          resolversRef.current.delete('autonomous');
          resolve(payload);
        }
        scheduleIdleRelease();
      }
    };
    workerRef.current = worker;
    return worker;
  }, [scheduleIdleRelease]);

  useEffect(() => {
    return () => {
      clearIdleTimer();
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, [clearIdleTimer]);

  const generateAutonomousSetup = useCallback((components: any[], wires: any[], newComp: any, manifest: any, boardId: string | null, pinDefs: any, allowBreadboard: boolean = false, isRewire: boolean = false) => {
    clearIdleTimer();
    const worker = ensureWorker();
    return new Promise((resolve) => {
      resolversRef.current.set('autonomous', resolve);
      worker.postMessage({
        type: 'GENERATE_AUTONOMOUS_SETUP',
        payload: { components, wires, newComp, manifest, boardId, pinDefs, allowBreadboard, isRewire }
      });
    });
  }, [clearIdleTimer, ensureWorker]);

  return { generateAutonomousSetup };
}
