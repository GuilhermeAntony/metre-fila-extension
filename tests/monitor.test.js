import test from 'node:test';
import assert from 'node:assert/strict';
import { QueueMonitor, emptySession } from '../extension/lib/monitor.js';
import { normalizeSnapshot } from '../extension/lib/protocol.js';
import { MANUAL_MIN_MS, POLL_MS } from '../extension/config.js';

// Synthetic data confined to tests; no real account, session or queue is used.
const snap = (overrides = {}) => ({
  subject: 'fixture-account-a', version: 1, position: 3,
  status: 'available', shouldAlert: false, alertKey: null, ...overrides,
});
const prefs = { notifyTurn: true, notifyChanges: true, muted: false };
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness({ saved, responses = [], io: overrides = {}, settings = prefs } = {}) {
  let time = 1_000_000;
  const calls = [], saves = [], notices = [], schedules = [];
  const queue = [...responses];
  const io = {
    async save(session, state, epoch) { saves.push({ session: structuredClone(session), state: structuredClone(state), epoch }); },
    async notify(kind, epoch) { notices.push({ kind, epoch }); },
    async clearNotifications() { notices.length = 0; },
    async schedule(at) { schedules.push(at); },
    ...overrides,
  };
  const api = async (options) => {
    calls.push(options);
    assert.ok(queue.length, 'test must explicitly provide every synthetic API response');
    const response = queue.shift();
    if (response instanceof Error) throw response;
    return typeof response === 'function' ? response(options) : response;
  };
  const monitor = new QueueMonitor({ api, io, saved, prefs: settings, now: () => time, random: () => 1 });
  return { monitor, calls, saves, notices, schedules, io, queue,
    advance(ms = POLL_MS) { time += ms; }, now() { return time; } };
}

test('initial connection uses a quiet authoritative baseline and public state excludes identity', async () => {
  const h = harness({ responses: [snap({ shouldAlert: true, alertKey: 'synthetic-existing-call' })] });
  await h.monitor.connect();
  assert.equal(h.monitor.connection, 'connected');
  assert.equal(h.calls.length, 1);
  assert.equal(h.notices.length, 0);
  assert.equal(h.monitor.publicState().mode, 'periodic');
  assert.deepEqual(h.monitor.publicState().snapshot, { position: 3, status: 'available', shouldAlert: true });
  assert.deepEqual(h.monitor.session.seen, ['synthetic-existing-call']);
  assert.equal(h.schedules.at(-1), h.now() + POLL_MS);
});

test('monitors changes with popup absent; deduplicates repeated snapshots and turn calls', async () => {
  const h = harness({ responses: [snap(), snap({ version: 2, position: 2 }), snap({ version: 2, position: 2 }),
    snap({ version: 3, position: 2, shouldAlert: true, alertKey: 'synthetic-call-3' }),
    snap({ version: 3, position: 2, shouldAlert: true, alertKey: 'synthetic-call-3' })] });
  await h.monitor.connect();
  for (let index = 0; index < 4; index++) { h.advance(); await h.monitor.refresh(); }
  assert.deepEqual(h.notices.map(n => n.kind), ['change', 'turn']);
  assert.equal(h.calls.length, 5);
  assert.equal(h.monitor.publicState().snapshot.position, 2);
});

test('ignores out-of-order versions and hides stale state until reconciled', async () => {
  const h = harness({ responses: [snap({ version: 4 }), snap({ version: 3, position: 99 }), snap({ version: 5, position: 2 })] });
  await h.monitor.connect();
  h.advance(); await h.monitor.refresh();
  assert.equal(h.monitor.connection, 'reconnecting');
  assert.equal(h.monitor.session.snapshot.version, 4);
  assert.equal(h.monitor.publicState().snapshot, null);
  assert.equal(h.notices.length, 0);
  h.advance(); await h.monitor.refresh();
  assert.equal(h.monitor.connection, 'connected');
  assert.equal(h.monitor.publicState().snapshot.position, 2);
});

test('same version with changed position or status is inconsistent, never applied', async () => {
  for (const change of [{ position: 99 }, { status: 'busy' }]) {
    const h = harness({ responses: [snap(), snap(change)] });
    await h.monitor.connect(); h.advance(); await h.monitor.refresh();
    assert.equal(h.monitor.connection, 'reconnecting');
    assert.equal(h.monitor.session.snapshot.position, 3);
    assert.equal(h.monitor.session.snapshot.status, 'available');
    assert.equal(h.notices.length, 0);
  }
});

test('same version cannot introduce an unversioned turn event', async () => {
  const h = harness({ responses: [snap(), snap({ shouldAlert: true, alertKey: 'synthetic-inconsistent-call' })] });
  await h.monitor.connect(); h.advance(); await h.monitor.refresh();
  assert.equal(h.monitor.connection, 'reconnecting');
  assert.equal(h.monitor.session.snapshot.shouldAlert, false);
  assert.equal(h.notices.length, 0);
});

test('server acknowledgement can silence the current turn without a queue version change', async () => {
  const called = snap({ shouldAlert: true, alertKey: 'synthetic-ack-call' });
  const h = harness({ responses: [called, { ...called, shouldAlert: false }, called] });
  await h.monitor.connect(); h.advance(); await h.monitor.refresh();
  assert.equal(h.monitor.connection, 'connected');
  assert.equal(h.monitor.publicState().snapshot.shouldAlert, false);
  h.advance(); await h.monitor.refresh();
  assert.equal(h.monitor.connection, 'reconnecting');
  assert.equal(h.monitor.session.snapshot.shouldAlert, false);
  assert.equal(h.notices.length, 0);
});

test('muted alerts are consumed and do not replay after unmute', async () => {
  const alert = snap({ version: 2, shouldAlert: true, alertKey: 'synthetic-muted' });
  const h = harness({ responses: [snap(), alert, alert] });
  await h.monitor.connect();
  await h.monitor.setPreferences({ ...prefs, muted: true });
  h.advance(); await h.monitor.refresh();
  await h.monitor.setPreferences(prefs);
  h.advance(); await h.monitor.refresh();
  assert.equal(h.notices.length, 0);
  assert.deepEqual(h.monitor.session.seen, ['synthetic-muted']);
});

test('session expiry clears account data, deduplication, notifications and alarm', async () => {
  const expired = Object.assign(new Error('synthetic expiry'), { kind: 'expired' });
  const h = harness({ responses: [snap(), expired] });
  await h.monitor.connect(); h.advance(); await h.monitor.refresh();
  assert.equal(h.monitor.connection, 'expired');
  assert.deepEqual(h.monitor.session, emptySession());
  assert.equal(h.monitor.publicState().snapshot, null);
  assert.equal(h.schedules.at(-1), null);
});

test('offline hides unconfirmed data and recovers with a full fresh snapshot', async () => {
  const offline = Object.assign(new Error('synthetic network loss'), { kind: 'offline' });
  const h = harness({ responses: [snap(), offline, snap({ version: 3, status: 'busy' })] });
  await h.monitor.connect(); h.advance(); await h.monitor.refresh();
  assert.equal(h.monitor.connection, 'offline');
  assert.equal(h.monitor.publicState().snapshot, null);
  assert.equal(h.monitor.session.attempts, 1);
  assert.equal(h.monitor.session.nextAllowedAt, h.now() + 30_000);
  h.advance(30_000); await h.monitor.refresh();
  assert.equal(h.monitor.connection, 'connected');
  assert.equal(h.monitor.session.attempts, 0);
  assert.equal(h.monitor.publicState().snapshot.status, 'busy');
});

test('server Retry-After is respected by manual refresh and repeated connect', async () => {
  const limited = Object.assign(new Error('synthetic rate limit'), { kind: 'limited', waitMs: 120_000 });
  const h = harness({ responses: [limited, snap()] });
  await h.monitor.connect();
  assert.equal(h.monitor.session.nextAllowedAt, h.now() + 120_000);
  h.advance(MANUAL_MIN_MS); await h.monitor.refresh(); await h.monitor.connect();
  assert.equal(h.calls.length, 1);
  h.advance(120_000); await h.monitor.refresh();
  assert.equal(h.calls.length, 2);
  assert.equal(h.monitor.connection, 'connected');
});

test('simultaneous refresh calls share one in-flight request', async () => {
  const reply = deferred();
  const h = harness({ responses: [snap(), () => reply.promise] });
  await h.monitor.connect(); h.advance();
  const first = h.monitor.refresh(), second = h.monitor.refresh();
  assert.equal(first, second);
  await tick();
  assert.equal(h.calls.length, 2);
  reply.resolve(snap({ version: 2 }));
  await Promise.all([first, second]);
});

test('disconnect aborts in-flight request and rejects a late response even if server ignores abort', async () => {
  const reply = deferred();
  const h = harness({ responses: [snap(), () => reply.promise] });
  await h.monitor.connect(); h.advance();
  const pending = h.monitor.refresh(); await tick();
  const signal = h.calls.at(-1).signal;
  await h.monitor.disconnect();
  assert.equal(signal.aborted, true);
  reply.resolve(snap({ version: 2, shouldAlert: true, alertKey: 'synthetic-late' }));
  await pending;
  assert.deepEqual(h.monitor.session, emptySession());
  assert.equal(h.monitor.connection, 'disconnected');
  assert.equal(h.notices.length, 0);
  assert.equal(h.schedules.at(-1), null);
});

test('account switch with same agent clears previous account instead of applying new state', async () => {
  const normalizeAccount = (id, version) => normalizeSnapshot({ version, viewer: { id, agentId: 'synthetic-shared-agent', role: 'support' },
    agents: [{ id: 'synthetic-shared-agent', queuePosition: 2, status: 'available' }], turnAlert: { shouldAlert: false, key: null } });
  const h = harness({ responses: [normalizeAccount('synthetic-user-a', 1), normalizeAccount('synthetic-user-b', 2)] });
  await h.monitor.connect(); h.advance(); await h.monitor.refresh();
  assert.equal(h.monitor.connection, 'disconnected');
  assert.deepEqual(h.monitor.session, emptySession());
  assert.equal(h.monitor.publicState().snapshot, null);
  assert.equal(h.notices.length, 0);
});

test('service-worker suspension restores deduplication but hides data until session validation', async () => {
  const alert = snap({ version: 2, shouldAlert: true, alertKey: 'synthetic-suspend-call' });
  const original = harness({ responses: [snap(), alert] });
  await original.monitor.connect(); original.advance(); await original.monitor.refresh();
  assert.equal(original.notices.length, 1);
  const resumed = harness({ saved: structuredClone(original.monitor.session), responses: [alert] });
  assert.equal(resumed.monitor.connection, 'reconnecting');
  assert.equal(resumed.monitor.publicState().snapshot, null);
  resumed.advance(2 * POLL_MS); await resumed.monitor.refresh();
  assert.equal(resumed.monitor.connection, 'connected');
  assert.equal(resumed.notices.length, 0);
});

test('browser restart with empty session does not expose or auto-load a previous account', async () => {
  const h = harness();
  await h.monitor.refresh();
  assert.equal(h.monitor.connection, 'disconnected');
  assert.deepEqual(h.monitor.session, emptySession());
  assert.equal(h.calls.length, 0);
  assert.equal(h.monitor.publicState().snapshot, null);
});

test('disconnect during pending connect IO wins and does not restart monitoring', async () => {
  const blockedSave = deferred();
  let held = false;
  const h = harness({ responses: [snap()], io: {
    async save(session, state) {
      if (!held && state.connection === 'loading' && !session.enabled) { held = true; await blockedSave.promise; }
    },
  } });
  const connecting = h.monitor.connect(); await tick();
  await h.monitor.disconnect();
  blockedSave.resolve(); await connecting;
  assert.equal(h.monitor.connection, 'disconnected');
  assert.deepEqual(h.monitor.session, emptySession());
  assert.equal(h.calls.length, 0);
  assert.equal(h.schedules.at(-1), null);
});

test('disconnect during throttled refresh IO cannot recreate a cancelled alarm', async () => {
  const h = harness({ responses: [snap()] });
  await h.monitor.connect();
  const blockedSave = deferred();
  h.io.save = async () => { await blockedSave.promise; };
  const pending = h.monitor.refresh(); await tick();
  h.io.save = async () => {};
  await h.monitor.disconnect();
  blockedSave.resolve(); await pending;
  assert.equal(h.monitor.connection, 'disconnected');
  assert.equal(h.schedules.at(-1), null);
});

test('disconnect during persistence suppresses planned notification and further scheduling', async () => {
  const h = harness({ responses: [snap(), snap({ version: 2, shouldAlert: true, alertKey: 'synthetic-race-call' })] });
  await h.monitor.connect(); h.advance();
  const persisted = deferred(), release = deferred();
  h.io.save = async (session, state) => {
    if (state.connection === 'connected') { persisted.resolve(); await release.promise; }
  };
  const pending = h.monitor.refresh(); await persisted.promise;
  await h.monitor.disconnect();
  release.resolve(); await pending;
  assert.equal(h.monitor.connection, 'disconnected');
  assert.equal(h.notices.length, 0);
  assert.equal(h.schedules.at(-1), null);
});

test('initial persistence failure releases the request and allows recovery', async () => {
  const h = harness({ responses: [snap(), snap({ version: 2 })] });
  await h.monitor.connect(); h.advance();
  const originalSave = h.io.save;
  let failures = 1;
  h.io.save = async (...args) => {
    if (failures-- > 0) throw new Error('synthetic storage failure');
    return originalSave(...args);
  };
  await h.monitor.refresh();
  assert.equal(h.monitor.request, null);
  assert.equal(h.monitor.abort, null);
  assert.equal(h.monitor.connection, 'reconnecting');
  assert.equal(h.calls.length, 1);
  h.advance(30_000); await h.monitor.refresh();
  assert.equal(h.calls.length, 2);
  assert.equal(h.monitor.connection, 'connected');
});

test('persistent storage failure never leaves the monitor locked', async () => {
  const h = harness({ responses: [snap(), snap({ version: 2 })] });
  await h.monitor.connect(); h.advance();
  const originalSave = h.io.save;
  h.io.save = async () => { throw new Error('synthetic storage failure'); };
  await assert.rejects(h.monitor.refresh(), /synthetic storage failure/);
  assert.equal(h.monitor.request, null);
  h.io.save = originalSave;
  h.advance(30_000); await h.monitor.refresh();
  assert.equal(h.monitor.connection, 'connected');
});
