import { POLL_MS, MANUAL_MIN_MS, RECOVERY_MS } from '../config.js';
import { DEFAULT_PREFS, notificationPlan, retryDelay } from './protocol.js';

export function emptySession() {
  return { enabled: false, subject: null, snapshot: null, seen: [], lastSync: null,
    nextAllowedAt: 0, nextPollAt: 0, attempts: 0 };
}

/** Browser-independent state machine; all browser effects go through injected IO. */
export class QueueMonitor {
  constructor({ api, io, saved, prefs = DEFAULT_PREFS, now = Date.now, random = Math.random }) {
    this.api = api; this.io = io; this.now = now; this.random = random; this.prefs = prefs;
    this.session = saved?.enabled ? { ...emptySession(), ...saved } : emptySession();
    this.connection = this.session.enabled ? 'reconnecting' : 'disconnected';
    this.detail = this.session.enabled ? 'Verificando a sessão e o estado atual.' : 'Entre no site e conecte a extensão. O acompanhamento também registra sua presença no Metre.';
    this.epoch = 0; this.request = null; this.abort = null; this.fresh = false;
  }
  publicState() {
    const s = this.session;
    return { connection: this.connection, mode: 'periodic', snapshot: this.fresh && s.snapshot ? {
      position: s.snapshot.position, status: s.snapshot.status, shouldAlert: s.snapshot.shouldAlert,
      ...(s.snapshot.rotation && { rotation: s.snapshot.rotation })
    } : null, lastSync: s.lastSync, detail: this.detail, preferences: this.prefs };
  }
  async publish() { await this.io.save(this.session, this.publicState(), this.epoch); }
  cancel() { this.epoch++; this.abort?.abort(); this.abort = null; this.request = null; this.fresh = false; }
  async disconnect(connection = 'disconnected', detail = 'Você saiu da extensão. A sessão do site é independente.') {
    this.cancel(); this.session = emptySession(); this.connection = connection; this.detail = detail;
    const epoch = this.epoch;
    await this.publish();
    if (epoch !== this.epoch) return epoch;
    await this.io.clearNotifications(epoch);
    if (epoch === this.epoch) await this.io.schedule(null, epoch);
    return epoch;
  }
  async connect() {
    const throttle = this.session.nextAllowedAt;
    const epoch = await this.disconnect('loading', 'Verificando sua sessão no site.');
    if (epoch !== this.epoch) return;
    this.session.enabled = true;
    // Repeated connect cannot bypass a server Retry-After or the normal rate limit.
    this.session.nextAllowedAt = throttle;
    return this.refresh();
  }
  async setPreferences(prefs) { this.prefs = prefs; await this.publish(); if (prefs.muted) await this.io.clearNotifications(); }
  refresh({ hide = false } = {}) {
    if (!this.session.enabled) return this.publish();
    if (this.request) {
      if (hide) { this.fresh = false; void this.publish(); }
      return this.request;
    }
    if (hide) this.fresh = false;
    const now = this.now();
    if (now < this.session.nextAllowedAt) {
      const epoch = this.epoch;
      if (hide || !this.fresh) this.connection = 'reconnecting';
      this.detail = 'Aguardando o intervalo permitido para consultar novamente.';
      this.session.nextPollAt = Math.max(this.session.nextPollAt, this.session.nextAllowedAt);
      return this.publish().then(() => {
        if (epoch === this.epoch && this.session.enabled) return this.io.schedule(this.session.nextPollAt, epoch);
      });
    }
    const epoch = this.epoch;
    const controller = new AbortController(); this.abort = controller;
    // A routine background request does not mean the validated session disconnected.
    if (!this.fresh) this.connection = this.session.attempts ? 'reconnecting' : 'loading';
    this.session.nextAllowedAt = now + MANUAL_MIN_MS;
    const run = async () => {
      try {
        await this.publish();
        if (epoch !== this.epoch) return;
        const next = await this.api({ signal: controller.signal });
        if (epoch !== this.epoch) return;
        const s = this.session;
        if (s.subject && s.subject !== next.subject) {
          await this.disconnect('disconnected', 'A conta mudou. Conecte novamente para acompanhar a conta atual.'); return;
        }
        const previous = s.snapshot;
        const recovered = s.outageAlerted === true;
        if (previous && (next.version < previous.version ||
            (next.version === previous.version && (next.position !== previous.position || next.status !== previous.status ||
              (next.rotation && previous.rotation && JSON.stringify(next.rotation) !== JSON.stringify(previous.rotation)) ||
              next.alertKey !== previous.alertKey || (!previous.shouldAlert && next.shouldAlert))))) {
          this.fresh = false; this.connection = 'reconnecting'; this.detail = 'Resposta antiga ou inconsistente ignorada. Aguardando estado atual.';
          s.nextPollAt = this.now() + POLL_MS; await this.publish();
          if (epoch === this.epoch) await this.io.schedule(s.nextPollAt, epoch);
          return;
        }
        const plan = notificationPlan(previous, next, s.seen, this.prefs, !previous);
        s.subject = next.subject; s.snapshot = next; s.seen = plan.seen;
        s.lastSync = this.now(); s.attempts = 0; s.outageAlerted = false; s.nextPollAt = this.now() + POLL_MS;
        this.fresh = true; this.connection = 'connected';
        this.detail = `Atualização a cada ${POLL_MS / 1000} segundos após a consulta, enquanto a extensão estiver ativa. Pode atrasar após suspensão ou pausa do servidor.`;
        // Persist deduplication before emitting: prefer a missed notification after crash to a replay.
        await this.publish();
        if (epoch !== this.epoch) return;
        if (recovered) await this.io.clearNotifications(epoch);
        if (epoch !== this.epoch) return;
        if (plan.kind) await this.io.notify(plan.kind, this.epoch);
        if (epoch === this.epoch) await this.io.schedule(s.nextPollAt, epoch);
      } catch (error) {
        if (epoch !== this.epoch || error.kind === 'cancelled') return;
        if (error.kind === 'expired') {
          await this.disconnect('expired', 'Sessão expirada ou acesso negado. Entre no site e conecte novamente.');
          if (epoch + 1 === this.epoch) await this.io.notify('expired', this.epoch);
          return;
        }
        if (error.kind === 'contract') {
          await this.disconnect('blocked', 'A API retornou dados incompatíveis ou sem agente vinculado. A integração precisa ser verificada.');
          if (epoch + 1 === this.epoch) await this.io.notify('blocked', this.epoch);
          return;
        }
        const s = this.session;
        const alert = !s.outageAlerted;
        s.outageAlerted = true;
        s.attempts++; this.fresh = false;
        const delay = Math.max(RECOVERY_MS, retryDelay(s.attempts, this.random), error.waitMs ?? 0);
        s.nextAllowedAt = this.now() + delay; s.nextPollAt = s.nextAllowedAt;
        this.connection = error.kind === 'offline' ? 'offline' : 'reconnecting';
        this.detail = error.kind === 'limited' ? 'O servidor pediu uma pausa. A próxima tentativa respeitará esse prazo.' : 'Sem sincronização confirmada. Tentaremos reconectar automaticamente.';
        await this.publish();
        if (alert && epoch === this.epoch) await this.io.notify('connection', epoch);
        if (epoch === this.epoch) await this.io.schedule(s.nextPollAt, epoch);
      } finally { if (epoch === this.epoch) { this.request = null; this.abort = null; } }
    };
    this.request = run(); return this.request;
  }
}
