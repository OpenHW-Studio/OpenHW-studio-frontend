import { useEffect } from "react";
import {
  normalizeBoardKind,
  createDefaultMainCode,
  isProgrammableBoardType,
  isBreadboardType,
  isResistorType,
} from "../utils/hardwareUtils";
import { getDefaultMainFileName, mergeCodeSnippet } from "../projectUtils";
import { COMPONENT_REGISTRY } from "../utils/componentRegistry";
import {
  generateBoardAutocode,
  mergeBoardAutocode,
  baseAutocodeSource,
  recordAutocode,
  getGeneratedFile,
  setGeneratedFile,
} from "../utils/autocoding";

/**
 * Auto-code domain, extracted verbatim from SimulatorPage.jsx.
 * (handleAutoCode: board-trace, autowiring-worker snippet, library.txt
 *  merge, file resolve/create + snippet inject; plus the 250ms auto-effect
 *  that codes up to 3 newly-wired components when autoCodingEnabled.)
 *
 * handleAutoCode is a plain async closure (stable per render, same as the
 * original const) — CanvasSceneLayer receives it as onAutoCode. The effect
 * keeps its exact dep array. Worker URL kept verbatim (hook lives in
 * hooks/, so ../../workers/... resolves identically).
 * Verify via autocode + auto-coding-effect Playwright checks.
 */
export function useAutoCode({
  components,
  wires,
  setProjectFiles,
  activeCodeFileId,
  code,
  currentCodeRef,
  setCode,
  setOpenCodeTabs,
  setActiveCodeFileId,
  setCodeTab,
  setIsPanelOpen,
  setShowCodeExplorer,
  autoCodingEnabled,
  isRunning,
  liveEditingDisabled,
  projectFilesRef,
}) {
    const handleAutoCode = async (compId, options = {}) => {
      const { silent = false, openEditor = true } = options;
      console.log("[handleAutoCode] Triggered for component:", compId);
      const comp = components.find((c) => c.id === compId);
      if (!comp) {
        console.error("[handleAutoCode] Component not found in state:", compId);
        return;
      }

      // Find the board it is connected to (Recursive Tracing)
      const findConnectedBoardId = (currentId, visited = new Set()) => {
        if (visited.has(currentId)) return null;
        visited.add(currentId);

        // Check if current is a board
        const comp = components.find((c) => c.id === currentId);
        if (comp && isProgrammableBoardType(comp.type)) return comp.id;

        // Find all neighbors via wires
        for (const w of wires) {
          const fromParts = w.from.split(":");
          const toParts = w.to.split(":");

          let neighborId = null;
          if (fromParts[0] === currentId) neighborId = toParts[0];
          else if (toParts[0] === currentId) neighborId = fromParts[0];

          if (neighborId) {
            const boardId = findConnectedBoardId(neighborId, visited);
            if (boardId) return boardId;
          }
        }
        return null;
      };

      let targetBoardId = findConnectedBoardId(compId);

      if (!targetBoardId) {
        console.warn(
          "[handleAutoCode] No target board found for component:",
          compId,
        );
        if (!silent) alert("Component must be wired to a board first to generate code.");
        return;
      }

      console.log("[handleAutoCode] Target board found:", targetBoardId);
      const manifest = COMPONENT_REGISTRY[comp.type]?.manifest || {};
      const boardComp = components.find((c) => c.id === targetBoardId);
      const boardKind = normalizeBoardKind(boardComp?.type || "");

      // Board-aware generation first. esp32sim / Pyodide Pi / sbc-emu rp4b
      // need Arduino C++, CPython or guest shell respectively; the WASM
      // autowire engine only ever reads autocoding.arduino, so it cannot
      // produce those languages. Everything else keeps the worker path.
      const generated = generateBoardAutocode({
        boardComp,
        boardKind,
        compId,
        wires,
        components,
        manifest,
      });
      if (generated) {
        console.log("[handleAutoCode] Board snippet:", generated.family, generated.variant, generated.language, generated.pins);
        const filename = getDefaultMainFileName(boardKind, targetBoardId, {
          rp2040Mode: boardComp?.attrs?.env || "native",
        });
        const fileKey = `${targetBoardId}:${filename}`;
        const cached = getGeneratedFile(fileKey);
        const files = Array.isArray(projectFilesRef?.current) ? projectFilesRef.current : [];
        const existing = files.find(
          (f) => f.boardId === targetBoardId || f.id === filename || f.name === filename,
        ) || files.find((f) => f.kind === "code" || /\.(ino|py|c|cpp)$/i.test(f.name || ""));
        // Python/shell snippets are self-contained. createDefaultMainCode()
        // would prepend a MicroPython `from machine import Pin` preamble to
        // rp4a (its family token is 'rp4a', not 'pi*'), which the Pyodide host
        // cannot import. Generated families own their whole source file.
        const priorFileContent = cached ?? (existing
          ? (activeCodeFileId === existing.id || activeCodeFileId === existing.name
              ? currentCodeRef?.current || ""
              : existing.content || "")
          : "");
        const baseContent = generated.language === "arduino"
          ? (priorFileContent || createDefaultMainCode(boardKind, targetBoardId, {
              rp2040Mode: boardComp?.attrs?.env || "native",
            }))
          : baseAutocodeSource(priorFileContent, boardKind, generated.language);
        const resolvedTargetFileId = existing?.id || filename;
        setProjectFiles((prev) => {
          const list = Array.isArray(prev) ? [...prev] : [];
          const idx = list.findIndex((f) => f.id === resolvedTargetFileId);
          const prevFile = idx >= 0 ? list[idx] : null;
          const rawCurrent = cached ?? (prevFile
            ? (activeCodeFileId === prevFile.id || activeCodeFileId === prevFile.name
                ? currentCodeRef?.current || ""
                : prevFile.content || "")
            : baseContent);
          const currentContent = generated.language === "arduino"
            ? rawCurrent
            : baseAutocodeSource(rawCurrent, boardKind, generated.language);
          const content = mergeBoardAutocode(currentContent, generated, compId);
          setGeneratedFile(fileKey, content);
          recordAutocode({
            compId,
            componentType: comp.type,
            boardId: targetBoardId,
            boardType: boardComp?.type || "",
            boardKind,
            family: generated.family,
            language: generated.language,
            variant: generated.variant,
            pins: generated.pins,
            fileKey,
            cachedLen: cached ? cached.length : 0,
            filename,
            path: prevFile?.path || `project/${targetBoardId}/${filename}`,
            content,
          });
          const next = idx >= 0
            ? (() => { list[idx] = { ...list[idx], content, dirty: true }; return list; })()
            : [...list, {
                id: filename,
                path: `project/${targetBoardId}/${filename}`,
                name: filename,
                kind: "code",
                boardId: targetBoardId,
                boardKind,
                content,
                dirty: true,
              }];
          // Keep the live ref in step with the store so consecutive AutoCode
          // clicks (LED then OLED, or a re-run) merge into the same file.
          if (projectFilesRef && typeof projectFilesRef === "object") {
            projectFilesRef.current = next;
          }
          return next;
        });
        if (activeCodeFileId === resolvedTargetFileId && typeof setCode === "function") {
          const freshFile = (projectFilesRef?.current || []).find((f) => f.id === resolvedTargetFileId);
          setCode(freshFile?.content ?? mergeBoardAutocode(baseContent, generated, compId));
        }
        if (openEditor) {
          setOpenCodeTabs((tabs) => tabs.includes(resolvedTargetFileId) ? tabs : [...tabs, resolvedTargetFileId]);
          setActiveCodeFileId(resolvedTargetFileId);
          setCodeTab("code");
          setIsPanelOpen(true);
          setShowCodeExplorer(true);
        }
        return;
      }

      // Call the worker
      console.log("[handleAutoCode] Sending request to worker...");
      const worker = new Worker(
        new URL("../../../workers/autowiring.worker.ts", import.meta.url),
        { type: "module" },
      );
      const targetBoardKind = normalizeBoardKind(components.find((c) => c.id === targetBoardId)?.type || '');
      worker.postMessage({
        type: "GENERATE_CODE_SNIPPET",
        payload: { compId, wires, manifest, components, boardKind: targetBoardKind },
      });

      worker.onmessage = async (e) => {
        const { type, payload } = e.data;
        if (type === "AUTONOMOUS_RESULT") {
          const snippet = payload.code_snippet;
          console.log("[handleAutoCode] Worker returned snippet:", snippet);
          if (snippet?.asm) {
            // Retro boards assemble ASM in-WASM; a C setup()/loop() snippet
            // cannot be injected into <board>.asm. Append the ASM block with
            // stable markers so re-running autocode replaces it.
            const boardComp = components.find((c) => c.id === targetBoardId);
            const asmName = getDefaultMainFileName(normalizeBoardKind(boardComp.type), targetBoardId, {});
            const asmPath = `project/${targetBoardId}/${asmName}`;
            setProjectFiles((prev) => {
              const existing = prev.find((f) => f.id === asmPath || f.path === asmPath);
              const base = existing?.content || createDefaultMainCode(normalizeBoardKind(boardComp.type), targetBoardId, {});
              const start = `; autocoding for ${compId} start`;
              const end = `; autocoding for ${compId} end`;
              const without = base.split('\n');
              const kept = [];
              let skip = false;
              for (const line of without) {
                if (line.trim() === start) { skip = true; continue; }
                if (skip && line.trim() === end) { skip = false; continue; }
                if (!skip) kept.push(line);
              }
              const next = [...kept.filter((l, i, a) => i < a.length - 1 || l.trim() !== '')];
              if (next.length && next[next.length - 1].trim() !== '') next.push('');
              next.push(snippet.asm, '');
              const content = next.join('\n');
              if (existing) return prev.map((f) => f.id === existing.id ? { ...f, content, dirty: true } : f);
              return [...prev, {
                id: asmPath, path: asmPath, name: asmName, kind: 'code',
                boardId: targetBoardId, boardKind: normalizeBoardKind(boardComp.type), content, dirty: true,
              }];
            });
            if (openEditor) {
              setOpenCodeTabs((tabs) => tabs.includes(asmPath) ? tabs : [...tabs, asmPath]);
              setActiveCodeFileId(asmPath);
            }
            worker.terminate();
            return;
          }
          if (snippet) {
            const boardComp = components.find((c) => c.id === targetBoardId);
            const boardKind = normalizeBoardKind(boardComp.type);
            const filename = getDefaultMainFileName(boardKind, targetBoardId, {
              rp2040Mode: boardComp.attrs?.env || "native",
            });

            // Inject libraries if any
            if (payload.libraries && payload.libraries.length > 0) {
              console.log('[handleAutoCode] Libraries required:', payload.libraries);
              const libPath = `project/${targetBoardId}/library.txt`;
              setProjectFiles(prev => {
                const fileObj = prev.find(f => f.id === libPath);
                let currentContent = '';
                if (fileObj) {
                  currentContent = activeCodeFileId === libPath ? code : (fileObj.content || '');
                } else {
                  currentContent = `# Add your libraries here (one per line, e.g. ArduinoJson@6.21.3)\n`;
                }
                const lines = currentContent.split('\n').map(l => l.trim());
                const existingSet = new Set(
                  lines
                    .filter(l => l && !l.startsWith('#'))
                    .map(l => l.split('@')[0].trim().toLowerCase())
                );
                const linesToAdd = [];
                payload.libraries.forEach(lib => {
                  const cleanLib = String(lib).trim();
                  const libNameOnly = cleanLib.split('@')[0].trim().toLowerCase();
                  if (!existingSet.has(libNameOnly)) {
                    linesToAdd.push(cleanLib);
                  }
                });
                if (linesToAdd.length > 0) {
                  const newLines = [...currentContent.split('\n')];
                  linesToAdd.forEach(lib => {
                    if (newLines.length > 0 && newLines[newLines.length - 1].trim() !== '') {
                      newLines.push(lib);
                    } else if (newLines.length > 0 && newLines[newLines.length - 1].trim() === '') {
                      newLines[newLines.length - 1] = lib;
                    } else {
                      newLines.push(lib);
                    }
                  });
                  const nextContent = newLines.join('\n');
                  if (activeCodeFileId === libPath) {
                    setCode(nextContent);
                  }
                  if (fileObj) {
                    return prev.map(f => f.id === libPath ? { ...f, content: nextContent } : f);
                  } else {
                    return [...prev, {
                      id: libPath,
                      path: libPath,
                      name: 'library.txt',
                      kind: 'code',
                      boardId: targetBoardId,
                      boardKind: boardKind,
                      content: nextContent,
                      dirty: true
                    }];
                  }
                }
                return prev;
              });
            }

            let resolvedTargetFileId = filename;
            setProjectFiles((prev) => {
              let nextFiles = prev;
              let targetFile = nextFiles.find(
                (f) =>
                  f.boardId === targetBoardId ||
                  f.id === filename ||
                  f.name === filename,
              );
              if (!targetFile) {
                const codeFiles = nextFiles.filter(
                  (f) => f.kind === "code" || /\.(ino|py|c|cpp)$/i.test(f.name),
                );
                if (codeFiles.length > 0) {
                  targetFile = codeFiles[0];
                } else {
                  console.log(
                    "[handleAutoCode] Creating new file for injection:",
                    filename,
                  );
                  targetFile = {
                    id: filename,
                    path: filename,
                    name: filename,
                    kind: "code",
                    boardId: targetBoardId,
                    boardKind: boardKind,
                    content: createDefaultMainCode(boardKind, targetBoardId, {
                      rp2040Mode: boardComp.attrs?.env || "native",
                    }),
                    dirty: false,
                  };
                  nextFiles = [...nextFiles, targetFile];
                }
              }
              resolvedTargetFileId = targetFile.id;

              console.log(
                "[handleAutoCode] Injecting code into file:",
                targetFile.id,
              );
              return nextFiles.map((f) => {
                if (f.id === targetFile.id) {
                  const currentContent =
                    activeCodeFileId === f.id || activeCodeFileId === f.name
                      ? currentCodeRef.current
                      : f.content;
                  const newContent = mergeCodeSnippet(
                    currentContent,
                    snippet,
                    compId,
                  );
                  // Also update live code if it's the active file
                  if (activeCodeFileId === targetFile.id) {
                    setCode(newContent);
                  }
                  return { ...f, content: newContent, dirty: true };
                }
                return f;
              });
            });

            if (openEditor) {
              setOpenCodeTabs((prevTabs) =>
                prevTabs.includes(resolvedTargetFileId)
                  ? prevTabs
                  : [...prevTabs, resolvedTargetFileId],
              );
              setActiveCodeFileId(resolvedTargetFileId);
              setCodeTab("code");
              setIsPanelOpen(true);
              setShowCodeExplorer(true);
            }
          } else {
            console.warn("[handleAutoCode] Worker returned empty snippet.");
          }
        }
        worker.terminate();
      };
    };
    useEffect(() => {
      if (!autoCodingEnabled || isRunning || liveEditingDisabled) return;

      const hasAutocodeSnippet = (compId) =>
        projectFilesRef.current.some((file) =>
          String(file.content || "").includes(`autocoding for ${compId} start`),
        );

      const touchesBoard = (compId) => {
        const visited = new Set();
        const stack = [compId];
        while (stack.length > 0) {
          const current = stack.pop();
          if (!current || visited.has(current)) continue;
          visited.add(current);
          const comp = components.find((c) => c.id === current);
          if (comp && isProgrammableBoardType(comp.type)) return true;
          for (const wire of wires) {
            const [fromComp] = String(wire.from || "").split(":");
            const [toComp] = String(wire.to || "").split(":");
            if (fromComp === current && !visited.has(toComp)) stack.push(toComp);
            if (toComp === current && !visited.has(fromComp)) stack.push(fromComp);
          }
        }
        return false;
      };

      const timer = window.setTimeout(() => {
        components
          .filter((comp) =>
            !isProgrammableBoardType(comp.type) &&
            !isBreadboardType(comp.type) &&
            !isResistorType(comp.type) &&
            !hasAutocodeSnippet(comp.id) &&
            touchesBoard(comp.id),
          )
          .slice(0, 3)
          .forEach((comp) => {
            handleAutoCode(comp.id, { silent: true, openEditor: false });
          });
      }, 250);

      return () => window.clearTimeout(timer);
    }, [autoCodingEnabled, components, wires, isRunning, liveEditingDisabled]);


  return { handleAutoCode };
}
