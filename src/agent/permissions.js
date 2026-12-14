/**
 * Permission policy for agent tool execution (AI Agent UI).
 *
 * MUTATING_TOOLS is the explicit set blocked in Read-only mode and gated
 * behind approval in Ask mode. Read-only still allows inspect/run/assert:
 * getProject, validateCircuit, readComponent, reloadComponents, getTrace,
 * assert, snapshot, telemetrySummary, getFiles, readFile, memoryRead,
 * bridgeStatus, startCapture, compile, run, stop, interact, serialInput.
 *
 * DESTRUCTIVE_TOOLS always require confirmation, even in Auto mode.
 * MCP/relay (bridge) calls are NOT gated by this policy — the external
 * agent is the user's own dev tool; the panel activity log records them.
 */
export const MUTATING_TOOLS = [
  'agent.place',
  'agent.move',
  'agent.delete',
  'agent.setAttr',
  'agent.wire',
  'agent.unwire',
  'agent.setFirmware',
  'agent.writeFile',
  'agent.patchFile',
  'agent.deleteFile',
  'agent.createComponent',
  'agent.applyComponent',
  'agent.memoryWrite',
  'agent.undoLast',
];

export const MUTATING_TOOL_SET = new Set(MUTATING_TOOLS);

export const DESTRUCTIVE_TOOLS = ['agent.delete', 'agent.deleteFile'];
export const DESTRUCTIVE_TOOL_SET = new Set(DESTRUCTIVE_TOOLS);

export const PERMISSION_MODES = [
  { id: 'ask', label: 'Ask before changes' },
  { id: 'readonly', label: 'Read-only' },
  { id: 'auto', label: 'Auto-apply project changes' },
];

/**
 * @returns {{action:'allow'|'approve'|'block', reason:string}}
 */
export function permissionDecision(tool, mode) {
  const m = mode === 'readonly' || mode === 'auto' ? mode : 'ask';
  const mutating = MUTATING_TOOL_SET.has(tool);
  const destructive = DESTRUCTIVE_TOOL_SET.has(tool);
  if (m === 'readonly') {
    if (mutating) {
      return {
        action: 'block',
        reason: `Blocked by Read-only mode: ${tool} mutates the project (mutating tools: ${MUTATING_TOOLS.join(', ')}). Switch permission in AI Agent Settings to allow edits.`,
      };
    }
    return { action: 'allow', reason: '' };
  }
  if (m === 'auto') {
    if (destructive) {
      return { action: 'approve', reason: `${tool} is destructive and always requires confirmation.` };
    }
    return { action: 'allow', reason: '' };
  }
  // ask (default)
  if (mutating) {
    return {
      action: 'approve',
      reason: destructive
        ? `${tool} is destructive and always requires confirmation.`
        : `${tool} mutates the project and requires confirmation in Ask mode.`,
    };
  }
  return { action: 'allow', reason: '' };
}
