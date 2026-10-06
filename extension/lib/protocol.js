export const STATUSES = Object.freeze(['available', 'busy', 'paused', 'away']);
export const DEFAULT_PREFS = Object.freeze({ notifyTurn: false, notifyChanges: false, notifyConnection: false, muted: false });
export class ProtocolError extends Error { constructor() { super('Contrato de dados incompatível.'); this.name = 'ProtocolError'; } }
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = value => (typeof value === 'string' && value.length > 0 && value.length <= 256) || (Number.isSafeInteger(value) && value >= 0);

/** Project only the viewer's agent. Never persist the full team/history response. */
export function normalizeSnapshot(raw) {
  if (!object(raw) || !Number.isSafeInteger(raw.version) || raw.version < 0 ||
      !object(raw.viewer) || typeof raw.viewer.id !== 'string' || !id(raw.viewer.id) ||
      !['support', 'admin'].includes(raw.viewer.role) ||
      !(raw.viewer.agentId === null || id(raw.viewer.agentId)) || !Array.isArray(raw.agents) || raw.agents.length > 10_000 ||
      !object(raw.turnAlert) || typeof raw.turnAlert.shouldAlert !== 'boolean') throw new ProtocolError();
  const own = raw.agents.filter(agent => object(agent) && agent.id === raw.viewer.agentId);
  if (raw.viewer.agentId !== null && own.length !== 1) throw new ProtocolError();
  if (raw.viewer.agentId === null && raw.viewer.role !== 'admin') throw new ProtocolError();
  const agent = own[0] ?? null;
  if (agent && (!Number.isSafeInteger(agent.queuePosition) || agent.queuePosition < 0 || agent.queuePosition >= 1_000_000 ||
      !STATUSES.includes(agent.status))) throw new ProtocolError();
  const key = raw.turnAlert.key;
  if (key != null && (typeof key !== 'string' || !key.length || key.length > 512)) throw new ProtocolError();
  if (raw.turnAlert.shouldAlert && (!key || !agent)) throw new ProtocolError();
  return {
    subject: raw.viewer.id,
    version: raw.version,
    position: agent ? agent.queuePosition + 1 : null,
    status: agent ? agent.status : null,
    shouldAlert: raw.turnAlert.shouldAlert,
    alertKey: key ?? null
  };
}

export function preferences(value = {}) {
  if (!object(value)) value = {};
  return Object.fromEntries(Object.entries(DEFAULT_PREFS).map(([key, fallback]) => [key, typeof value[key] === 'boolean' ? value[key] : fallback]));
}
export function retryDelay(attempt, random = Math.random) {
  return Math.min(900_000, 30_000 * 2 ** Math.min(5, Math.max(0, attempt - 1))) * (0.8 + random() * 0.2);
}
export function retryAfter(value, now = Date.now()) {
  if (!value) return 0;
  const seconds = Number(value);
  const result = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(result) ? Math.max(0, result) : 0;
}
export function notificationPlan(previous, next, seen, prefs, baseline = false) {
  const changed = previous && (previous.position !== next.position || previous.status !== next.status);
  const freshTurn = next.shouldAlert && !seen.includes(next.alertKey);
  const updatedSeen = freshTurn ? [...seen, next.alertKey].slice(-128) : seen;
  // Consume keys even when muted; reopening/enabling alerts must not replay old calls.
  const kind = !baseline && !prefs.muted
    ? freshTurn && prefs.notifyTurn ? 'turn' : changed && prefs.notifyChanges ? 'change' : null
    : null;
  return { kind, seen: updatedSeen };
}
