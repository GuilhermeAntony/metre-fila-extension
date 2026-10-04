// Future, opt-in backend adapter. This module never creates a connection until start().
// See docs/REALTIME-MODULE.md for the proposed server protocol and its limitations.
const STATUSES = new Set(['available', 'busy', 'paused', 'away']);
const MAX_FRAME_SIZE = 65_536;
const SNAPSHOT_TIMEOUT_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 20_000;
const HEARTBEAT_TIMEOUT_MS = 45_000;

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value, max = 256) {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    !/[\u0000-\u001f\u007f]/u.test(value);
}

function timestamp(value) {
  if (typeof value !== 'string' || value.length > 40) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] &&
    hour <= 23 && minute <= 59 && second <= 59;
}

/** Validates and copies only protocol fields; never forwards arbitrary server properties. */
export function validateRealtimeFrame(value) {
  if (!plainObject(value) || !['snapshot', 'event'].includes(value.type) ||
      !identifier(value.eventId) || !identifier(value.subject) ||
      !Number.isSafeInteger(value.version) || value.version < 0 ||
      !timestamp(value.occurredAt) || !plainObject(value.data)) return null;
  const { position, status, shouldAlert, alertKey } = value.data;
  if (!(position === null || (Number.isSafeInteger(position) && position >= 1)) ||
      !(status === null || STATUSES.has(status)) || typeof shouldAlert !== 'boolean' ||
      !(alertKey === null || identifier(alertKey)) ||
      (status === null && (position !== null || shouldAlert || alertKey !== null)) ||
      (shouldAlert && alertKey === null)) return null;
  return {
    type: value.type, eventId: value.eventId, version: value.version,
    subject: value.subject, occurredAt: value.occurredAt,
    data: { position, status, shouldAlert, alertKey },
  };
}

/**
 * WSS client for a PROPOSED backend contract, not an existing Pulso endpoint.
 * Callbacks run synchronously. The caller is responsible for authoritative account
 * binding, persistence, notifications, and MV3 wake-up alarms.
 */
export class RealtimeChannel {
  constructor({
    url, allowedOrigin, expectedSubject = null,
    WebSocketImpl = globalThis.WebSocket,
    authenticate, onSnapshot = () => {}, onEvent = () => {},
    onStatus = () => {}, onExpired = () => {}, getResumeVersion = () => null,
    timers = globalThis, now = () => Date.now(), random = () => Math.random(),
  }) {
    const endpoint = new URL(url);
    if (endpoint.protocol !== 'wss:' || endpoint.username || endpoint.password ||
        endpoint.hash || endpoint.search) {
      throw new TypeError('O canal exige WSS sem credenciais, query ou fragmento.');
    }
    if (allowedOrigin !== undefined && endpoint.origin !== allowedOrigin) {
      throw new TypeError('Origem WSS não autorizada.');
    }
    if (expectedSubject !== null && !identifier(expectedSubject)) {
      throw new TypeError('Identificador de sessão inválido.');
    }
    if (typeof WebSocketImpl !== 'function' || typeof authenticate !== 'function' ||
        [onSnapshot, onEvent, onStatus, onExpired, getResumeVersion, now, random]
          .some((callback) => typeof callback !== 'function') ||
        typeof timers.setTimeout !== 'function' || typeof timers.clearTimeout !== 'function') {
      throw new TypeError('Dependências do canal inválidas.');
    }
    this.url = endpoint.href;
    this.WebSocketImpl = WebSocketImpl;
    this.authenticate = authenticate;
    this.onSnapshot = onSnapshot;
    this.onEvent = onEvent;
    this.onStatus = onStatus;
    this.onExpired = onExpired;
    this.getResumeVersion = getResumeVersion;
    this.now = now;
    this.random = random;
    this.setTimeout = timers.setTimeout.bind(timers);
    this.clearTimeout = timers.clearTimeout.bind(timers);
    this.expectedSubject = expectedSubject;
    this.subject = expectedSubject;
    this.version = -1;
    this.eventIds = new Set();
    this.running = false;
    this.online = true;
    this.socket = null;
    this.generation = 0;
    this.attempt = 0;
    this.retryTimer = null;
    this.connectionTimers = new Set();
    this.awaitingSnapshot = true;
    this.authenticated = false;
    this.pendingPing = null;
    this.snapshotTimer = null;
    this.pingSequence = 0;
    this.lastPongAt = 0;
  }

  start() {
    if (this.running) return;
    this.running = true;
    if (this.online) this.connect();
    else this.onStatus({ state: 'offline', reason: 'network', attempt: this.attempt });
  }

  /** Stops work and removes all identity, sequence and deduplication state. */
  stop() {
    this.running = false;
    this.cancelRetry();
    this.disposeConnection();
    this.subject = this.expectedSubject;
    this.version = -1;
    this.eventIds.clear();
    this.attempt = 0;
    this.onStatus({ state: 'idle', reason: 'stopped', attempt: 0 });
  }

  /** Optional signal from the service worker's online/offline detection. */
  setOnline(online) {
    if (typeof online !== 'boolean') throw new TypeError('Estado da rede inválido.');
    if (this.online === online) return;
    this.online = online;
    if (!this.running) return;
    this.cancelRetry();
    this.disposeConnection();
    if (online) this.connect();
    else this.onStatus({ state: 'offline', reason: 'network', attempt: this.attempt });
  }

  /** Clears the event gate until an authoritative snapshot has been received. */
  requestSnapshot() {
    if (!this.running || !this.authenticated || !this.socket) return false;
    return this.sendSnapshotRequest(this.generation);
  }

  current(generation) {
    return this.running && this.online && this.generation === generation;
  }

  connect() {
    if (!this.running || !this.online) return;
    this.disposeConnection();
    const generation = this.generation;
    this.onStatus({ state: this.attempt ? 'reconnecting' : 'connecting', attempt: this.attempt });
    if (!this.current(generation)) return;
    try {
      this.socket = new this.WebSocketImpl(this.url);
    } catch {
      this.retry(generation, 'connection');
      return;
    }
    const socket = this.socket;
    this.later(() => this.retry(generation, 'connection_timeout'), SNAPSHOT_TIMEOUT_MS, generation);
    socket.onopen = () => { void this.open(generation, socket); };
    socket.onmessage = (event) => this.receive(generation, event.data);
    socket.onerror = () => this.retry(generation, 'connection');
    socket.onclose = (event) => {
      if (!this.current(generation)) return;
      if (event.code === 4401 || event.code === 4403) this.expire(generation);
      else this.retry(generation, 'closed');
    };
  }

  async open(generation, socket) {
    if (!this.current(generation) || socket !== this.socket) return;
    this.clearConnectionTimers();
    // Bound a stalled token acquisition; late resolutions are rejected by generation.
    this.later(() => this.retry(generation, 'authentication_timeout'), SNAPSHOT_TIMEOUT_MS, generation);
    let token;
    try {
      token = await this.authenticate();
    } catch (error) {
      if (!this.current(generation)) return;
      if (error?.code === 'SESSION_EXPIRED') this.expire(generation);
      else this.retry(generation, 'authentication');
      return;
    }
    if (!this.current(generation) || socket !== this.socket) return;
    if (!identifier(token, 8192)) {
      this.expire(generation);
      return;
    }
    this.clearConnectionTimers();
    // Tokens are never placed in URLs, persisted, logged or retained as members.
    if (!this.send({ type: 'authenticate', protocol: 1, token }, generation)) return;
    token = undefined;
    this.authenticated = true;
    this.lastPongAt = this.now();
    if (!this.sendSnapshotRequest(generation)) return;
    this.heartbeat(generation);
  }

  sendSnapshotRequest(generation) {
    let resumeVersion;
    try { resumeVersion = this.getResumeVersion(); } catch { resumeVersion = null; }
    const persisted = Number.isSafeInteger(resumeVersion) && resumeVersion >= 0 ? resumeVersion : -1;
    const afterVersion = Math.max(this.version, persisted);
    this.version = afterVersion;
    this.awaitingSnapshot = true;
    if (this.snapshotTimer !== null) this.cancelConnectionTimer(this.snapshotTimer);
    this.snapshotTimer = this.later(
      () => this.retry(generation, 'snapshot_timeout'), SNAPSHOT_TIMEOUT_MS, generation,
    );
    return this.send({ type: 'snapshot_request', protocol: 1, afterVersion: afterVersion < 0 ? null : afterVersion }, generation);
  }

  send(frame, generation) {
    if (!this.current(generation) || !this.socket || this.socket.readyState !== 1) return false;
    try { this.socket.send(JSON.stringify(frame)); return true; }
    catch { this.retry(generation, 'connection'); return false; }
  }

  receive(generation, raw) {
    if (!this.current(generation) || !this.authenticated) return;
    if (typeof raw !== 'string' || raw.length > MAX_FRAME_SIZE) {
      this.retry(generation, 'protocol');
      return;
    }
    let value;
    try { value = JSON.parse(raw); } catch { this.retry(generation, 'protocol'); return; }
    if (!plainObject(value)) { this.retry(generation, 'protocol'); return; }
    if (value.type === 'session_expired') { this.expire(generation); return; }
    if (value.type === 'pong') {
      if (this.pendingPing && value.nonce === this.pendingPing.nonce) {
        this.cancelConnectionTimer(this.pendingPing.timer);
        this.pendingPing = null;
        this.lastPongAt = this.now();
      }
      return;
    }
    const frame = validateRealtimeFrame(value);
    if (!frame) { this.retry(generation, 'protocol'); return; }
    if (this.subject !== null && frame.subject !== this.subject) {
      this.expire(generation, 'account_changed');
      return;
    }
    if (frame.type === 'event' && this.awaitingSnapshot) return;
    if (frame.type === 'snapshot' && !this.awaitingSnapshot) return;
    // A reconnect may confirm the same version, but must never roll state back.
    if (frame.version < this.version || (frame.type === 'event' &&
        (frame.version === this.version || this.eventIds.has(frame.eventId)))) return;
    this.subject = frame.subject;
    this.version = frame.version;
    this.eventIds.add(frame.eventId);
    if (this.eventIds.size > 256) this.eventIds.delete(this.eventIds.values().next().value);
    if (frame.type === 'snapshot') {
      this.awaitingSnapshot = false;
      if (this.snapshotTimer !== null) this.cancelConnectionTimer(this.snapshotTimer);
      this.snapshotTimer = null;
      this.attempt = 0;
      this.onSnapshot(frame);
      if (this.current(generation) && !this.awaitingSnapshot) this.onStatus({ state: 'connected', attempt: 0 });
    } else {
      this.onEvent(frame);
    }
  }

  heartbeat(generation) {
    if (!this.current(generation)) return;
    // Timers may run late after machine sleep; reconnect and resnapshot on wake.
    if (this.now() - this.lastPongAt > HEARTBEAT_TIMEOUT_MS) {
      this.retry(generation, 'heartbeat_timeout');
      return;
    }
    if (!this.pendingPing) {
      const nonce = `${generation}-${++this.pingSequence}`;
      const timer = this.later(() => this.retry(generation, 'heartbeat_timeout'), HEARTBEAT_TIMEOUT_MS, generation);
      this.pendingPing = { nonce, timer };
      if (!this.send({ type: 'ping', protocol: 1, nonce }, generation)) return;
    }
    this.later(() => this.heartbeat(generation), HEARTBEAT_INTERVAL_MS, generation);
  }

  retry(generation, reason) {
    if (!this.current(generation)) return;
    this.disposeConnection();
    this.cancelRetry();
    this.attempt += 1;
    const base = Math.min(60_000, 1000 * 2 ** Math.min(this.attempt - 1, 6));
    const sample = this.random();
    const jitter = Number.isFinite(sample) ? Math.max(0, Math.min(1, sample)) : 0.5;
    const retryInMs = Math.round(base * (0.5 + jitter * 0.5));
    const nextGeneration = this.generation;
    this.retryTimer = this.setTimeout(() => {
      this.retryTimer = null;
      if (this.current(nextGeneration)) this.connect();
    }, retryInMs);
    this.onStatus({ state: 'reconnecting', reason, attempt: this.attempt, retryInMs });
  }

  expire(generation, reason = 'session_expired') {
    if (!this.current(generation)) return;
    this.running = false;
    this.cancelRetry();
    this.disposeConnection();
    this.subject = this.expectedSubject;
    this.version = -1;
    this.eventIds.clear();
    this.onStatus({ state: 'expired', reason, attempt: 0 });
    this.onExpired();
  }

  later(callback, delay, generation) {
    const timer = this.setTimeout(() => {
      this.connectionTimers.delete(timer);
      if (this.current(generation)) callback();
    }, delay);
    this.connectionTimers.add(timer);
    return timer;
  }

  cancelConnectionTimer(timer) {
    this.clearTimeout(timer);
    this.connectionTimers.delete(timer);
  }

  clearConnectionTimers() {
    for (const timer of this.connectionTimers) this.clearTimeout(timer);
    this.connectionTimers.clear();
    this.pendingPing = null;
    this.snapshotTimer = null;
  }

  cancelRetry() {
    if (this.retryTimer !== null) this.clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  disposeConnection() {
    this.generation += 1;
    this.clearConnectionTimers();
    this.awaitingSnapshot = true;
    this.authenticated = false;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      try { socket.close(1000); } catch { /* Already closed; no server data is logged. */ }
    }
  }
}
