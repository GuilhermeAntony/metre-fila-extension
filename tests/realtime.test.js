import test from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeChannel, validateRealtimeFrame } from '../extension/lib/realtime.js';

// Synthetic protocol tests. These fixtures do not represent live queue data.
class FakeClock {
  time = 0;
  nextId = 0;
  jobs = new Map();
  setTimeout(callback, delay) {
    const id = ++this.nextId;
    this.jobs.set(id, { callback, at: this.time + delay });
    return id;
  }
  clearTimeout(id) { this.jobs.delete(id); }
  advance(ms) {
    const end = this.time + ms;
    for (;;) {
      const job = [...this.jobs.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!job || job[1].at > end) break;
      this.time = Math.max(this.time, job[1].at);
      this.jobs.delete(job[0]);
      job[1].callback();
    }
    this.time = end;
  }
  wakeAfter(ms) { this.time += ms; this.advance(0); }
}

function frame(type = 'snapshot', version = 1, overrides = {}) {
  return {
    type, eventId: `synthetic-${version}`, version, subject: 'synthetic-account-A',
    occurredAt: '2026-10-02T15:00:00.000Z',
    data: { position: 3, status: 'available', shouldAlert: false, alertKey: null },
    ...overrides,
  };
}

function fixture(options = {}) {
  const sockets = [];
  class FakeSocket {
    readyState = 0;
    sent = [];
    constructor(url) { this.url = url; sockets.push(this); }
    open() { this.readyState = 1; this.onopen?.(); }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    receive(value) { this.onmessage?.({ data: JSON.stringify(value) }); }
    close(code = 1000) { this.readyState = 3; this.closeCode = code; this.onclose?.({ code }); }
  }
  const clock = new FakeClock();
  const snapshots = [], events = [], statuses = [], expired = [];
  const channel = new RealtimeChannel({
    // Reserved example domain, used only by the in-memory fake transport.
    url: 'wss://queue.example.test/extension', allowedOrigin: 'wss://queue.example.test',
    WebSocketImpl: FakeSocket, timers: clock, now: () => clock.time, random: () => 0,
    authenticate: async () => 'synthetic-short-lived-token',
    onSnapshot: (value) => snapshots.push(value), onEvent: (value) => events.push(value),
    onStatus: (value) => statuses.push(value), onExpired: () => expired.push(true),
    ...options,
  });
  async function openLatest() {
    const socket = sockets.at(-1);
    socket.open();
    await Promise.resolve();
    await Promise.resolve();
    return socket;
  }
  return { channel, sockets, clock, snapshots, events, statuses, expired, openLatest };
}

test('WSS is inert until start and sends token only in the first application frame', async () => {
  const f = fixture();
  assert.equal(f.sockets.length, 0);
  f.channel.start();
  f.channel.start();
  assert.equal(f.sockets.length, 1);
  const socket = await f.openLatest();
  assert.equal(socket.url, 'wss://queue.example.test/extension');
  assert.deepEqual(socket.sent[0], { type: 'authenticate', protocol: 1, token: 'synthetic-short-lived-token' });
  assert.deepEqual(socket.sent[1], { type: 'snapshot_request', protocol: 1, afterVersion: null });
  assert.equal(f.statuses.at(-1).state, 'connecting');
  f.channel.stop();
});

test('rejects insecure endpoints, URL secrets, fragments and unapproved origins', () => {
  for (const url of [
    'http://queue.example.test/', 'ws://queue.example.test/',
    'wss://user:password@queue.example.test/', 'wss://queue.example.test/?token=secret',
    'wss://queue.example.test/#secret', 'wss://different.example.test/',
  ]) assert.throws(() => fixture({ url }), TypeError);
});

test('requires the snapshot before events and filters duplicate or older events', async () => {
  const f = fixture(); f.channel.start(); const socket = await f.openLatest();
  socket.receive(frame('event', 5));
  assert.equal(f.events.length, 0);
  socket.receive(frame('snapshot', 4));
  socket.receive(frame('event', 5));
  socket.receive(frame('event', 5));
  socket.receive(frame('event', 3));
  socket.receive(frame('event', 6, { eventId: 'synthetic-5' }));
  assert.deepEqual(f.events.map((value) => value.version), [5]);
  socket.receive(frame('event', 6));
  assert.deepEqual(f.events.map((value) => value.version), [5, 6]);
  assert.equal(f.statuses.at(-1).state, 'connected');
  f.channel.stop();
});

test('every reconnect requests a fresh snapshot and rejects rollback', async () => {
  const f = fixture(); f.channel.start(); const first = await f.openLatest();
  first.receive(frame('snapshot', 8));
  first.close(1006);
  assert.equal(f.statuses.at(-1).retryInMs, 500);
  f.clock.advance(500);
  const second = await f.openLatest();
  assert.deepEqual(second.sent[1], { type: 'snapshot_request', protocol: 1, afterVersion: 8 });
  second.receive(frame('event', 9));
  second.receive(frame('snapshot', 7));
  assert.equal(f.events.length, 0);
  assert.equal(f.snapshots.length, 1);
  second.receive(frame('snapshot', 8));
  second.receive(frame('event', 9));
  assert.equal(f.snapshots.length, 2);
  assert.equal(f.events.length, 1);
  f.channel.stop();
});

test('manual refresh gates events until its authoritative snapshot arrives', async () => {
  const f = fixture(); f.channel.start(); const socket = await f.openLatest();
  socket.receive(frame());
  assert.equal(f.channel.requestSnapshot(), true);
  socket.receive(frame('event', 2));
  assert.equal(f.events.length, 0);
  socket.receive(frame('snapshot', 2));
  socket.receive(frame('event', 3));
  assert.deepEqual(f.snapshots.map((value) => value.version), [1, 2]);
  assert.deepEqual(f.events.map((value) => value.version), [3]);
  f.channel.stop();
  assert.equal(f.channel.requestSnapshot(), false);
});

test('backoff grows with jitter and never exceeds 60 seconds', () => {
  const f = fixture({ random: () => 1 }); f.channel.start();
  const delays = [];
  for (let i = 0; i < 10; i += 1) {
    f.sockets.at(-1).close(1006);
    delays.push(f.statuses.at(-1).retryInMs);
    f.clock.advance(delays.at(-1));
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000, 60000]);
  f.channel.stop();
});

test('heartbeat tolerates valid pong replies and reconnects after a lost connection', async () => {
  const f = fixture(); f.channel.start(); const socket = await f.openLatest();
  socket.receive(frame());
  for (let i = 0; i < 4; i += 1) {
    socket.receive({ type: 'pong', nonce: socket.sent.at(-1).nonce });
    f.clock.advance(20_000);
  }
  assert.equal(f.sockets.length, 1);
  f.clock.advance(40_000);
  assert.equal(socket.readyState, 3);
  assert.equal(f.statuses.at(-1).reason, 'heartbeat_timeout');
  f.channel.stop();
});

test('unknown pong cannot keep an inactive connection alive', async () => {
  const f = fixture(); f.channel.start(); const socket = await f.openLatest();
  socket.receive(frame());
  socket.receive({ type: 'pong', nonce: 'wrong' });
  f.clock.advance(45_000);
  assert.equal(f.statuses.at(-1).reason, 'heartbeat_timeout');
  f.channel.stop();
});

test('waking after suspension reconnects instead of applying queued stale callbacks', async () => {
  const f = fixture(); f.channel.start(); const socket = await f.openLatest();
  socket.receive(frame());
  const oldCallback = socket.onmessage;
  f.clock.wakeAfter(90_000);
  assert.equal(f.statuses.at(-1).reason, 'heartbeat_timeout');
  oldCallback({ data: JSON.stringify(frame('event', 99)) });
  assert.equal(f.events.length, 0);
  f.clock.advance(500);
  const next = await f.openLatest();
  assert.equal(next.sent[1].type, 'snapshot_request');
  f.channel.stop();
});

test('offline stops transport and retry timers; online always obtains a new snapshot', async () => {
  const f = fixture(); f.channel.start(); const socket = await f.openLatest();
  socket.receive(frame());
  f.channel.setOnline(false);
  assert.equal(f.statuses.at(-1).state, 'offline');
  assert.equal(f.clock.jobs.size, 0);
  assert.equal(socket.readyState, 3);
  f.clock.advance(300_000);
  assert.equal(f.sockets.length, 1);
  f.channel.setOnline(true);
  const next = await f.openLatest();
  next.receive(frame('event', 2));
  assert.equal(f.events.length, 0);
  next.receive(frame('snapshot', 2));
  assert.equal(f.statuses.at(-1).state, 'connected');
  f.channel.stop();
});

test('session expiry clears state and never retries with expired credentials', async () => {
  for (const signal of ['frame', 4401, 4403]) {
    const f = fixture(); f.channel.start(); const socket = await f.openLatest();
    socket.receive(frame());
    if (signal === 'frame') socket.receive({ type: 'session_expired' });
    else socket.close(signal);
    assert.equal(f.expired.length, 1);
    assert.equal(f.statuses.at(-1).state, 'expired');
    assert.equal(f.channel.version, -1);
    assert.equal(f.channel.eventIds.size, 0);
    assert.equal(f.clock.jobs.size, 0);
    f.clock.advance(300_000);
    assert.equal(f.sockets.length, 1);
  }
});

test('a different account is never delivered through the old channel', async () => {
  const f = fixture(); f.channel.start(); const socket = await f.openLatest();
  socket.receive(frame());
  socket.receive(frame('event', 2, { subject: 'synthetic-account-B' }));
  assert.equal(f.events.length, 0);
  assert.equal(f.snapshots.length, 1);
  assert.equal(f.statuses.at(-1).reason, 'account_changed');
  assert.equal(f.expired.length, 1);
});

test('expected account binding rejects even a first snapshot for another account', async () => {
  const f = fixture({ expectedSubject: 'synthetic-account-B' });
  f.channel.start(); const socket = await f.openLatest();
  socket.receive(frame());
  assert.equal(f.snapshots.length, 0);
  assert.equal(f.expired.length, 1);
});

test('late authentication resolution after logout cannot send credentials or data', async () => {
  let finish;
  const f = fixture({ authenticate: () => new Promise((resolve) => { finish = resolve; }) });
  f.channel.start(); const socket = await f.openLatest();
  const oldMessage = socket.onmessage;
  f.channel.stop();
  finish('synthetic-late-token');
  await Promise.resolve(); await Promise.resolve();
  oldMessage({ data: JSON.stringify(frame()) });
  assert.equal(socket.sent.length, 0);
  assert.equal(f.snapshots.length, 0);
  assert.equal(f.clock.jobs.size, 0);
});

test('stop cancels every timer and resets version and event identifiers', async () => {
  const f = fixture(); f.channel.start(); const socket = await f.openLatest();
  socket.receive(frame('snapshot', 42));
  f.channel.stop();
  assert.equal(f.channel.version, -1);
  assert.equal(f.channel.subject, null);
  assert.equal(f.channel.eventIds.size, 0);
  assert.equal(f.clock.jobs.size, 0);
  f.channel.start(); const next = await f.openLatest();
  next.receive(frame('snapshot', 1, { subject: 'synthetic-account-B' }));
  assert.equal(f.snapshots.at(-1).subject, 'synthetic-account-B');
  f.channel.stop();
});

test('restored version after worker restart prevents applying older snapshots', async () => {
  const f = fixture({ getResumeVersion: () => 12, expectedSubject: 'synthetic-account-A' });
  f.channel.start(); const socket = await f.openLatest();
  assert.equal(socket.sent[1].afterVersion, 12);
  socket.receive(frame('snapshot', 11));
  assert.equal(f.snapshots.length, 0);
  socket.receive(frame('snapshot', 12));
  assert.equal(f.snapshots.length, 1);
  f.channel.stop();
});

test('connection, authentication, and missing snapshot each have finite timeouts', async () => {
  const notOpen = fixture(); notOpen.channel.start(); notOpen.clock.advance(15_000);
  assert.equal(notOpen.statuses.at(-1).reason, 'connection_timeout');
  notOpen.channel.stop();
  const auth = fixture({ authenticate: () => new Promise(() => {}) });
  auth.channel.start(); await auth.openLatest(); auth.clock.advance(15_000);
  assert.equal(auth.statuses.at(-1).reason, 'authentication_timeout');
  auth.channel.stop();
  const noSnapshot = fixture(); noSnapshot.channel.start(); await noSnapshot.openLatest();
  noSnapshot.clock.advance(15_000);
  assert.equal(noSnapshot.statuses.at(-1).reason, 'snapshot_timeout');
  noSnapshot.channel.stop();
});

test('authentication distinguishes session expiration from a transient failure', async () => {
  const expired = fixture({ authenticate: async () => { throw { code: 'SESSION_EXPIRED' }; } });
  expired.channel.start(); await expired.openLatest();
  assert.equal(expired.statuses.at(-1).state, 'expired');
  const transient = fixture({ authenticate: async () => { throw new Error('synthetic'); } });
  transient.channel.start(); await transient.openLatest();
  assert.equal(transient.statuses.at(-1).state, 'reconnecting');
  transient.channel.stop();
});

test('protocol validates actual status enum, safe versions, positions, alerts and timestamp', () => {
  for (const status of ['available', 'busy', 'paused', 'away']) {
    assert.ok(validateRealtimeFrame(frame('event', 1, {
      data: { position: 3, status, shouldAlert: false, alertKey: null },
    })));
  }
  assert.ok(validateRealtimeFrame(frame('snapshot', 0, {
    data: { position: null, status: null, shouldAlert: false, alertKey: null },
  })));
  for (const invalid of [
    { version: -1 }, { version: Number.MAX_SAFE_INTEGER + 1 }, { eventId: '' },
    { subject: 'bad\nsubject' }, { occurredAt: 'yesterday' }, { type: 'called' },
    { occurredAt: '2026-02-30T15:00:00.000Z' }, { occurredAt: '2026-10-02T24:00:00.000Z' },
    { data: { position: 0, status: 'available', shouldAlert: false, alertKey: null } },
    { data: { position: 1, status: 'waiting', shouldAlert: false, alertKey: null } },
    { data: { position: 1, status: null, shouldAlert: false, alertKey: null } },
    { data: { position: 1, status: 'available', shouldAlert: true, alertKey: null } },
    { data: { position: null, status: null, shouldAlert: true, alertKey: 'synthetic-alert' } },
  ]) assert.equal(validateRealtimeFrame(frame('event', 1, invalid)), null);
});

test('malformed and oversized frames terminate connection without delivering payloads', async () => {
  for (const bad of ['not JSON', 'x'.repeat(65_537), '[]', '{"type":"unrecognized"}']) {
    const f = fixture(); f.channel.start(); const socket = await f.openLatest();
    socket.onmessage({ data: bad });
    assert.equal(f.statuses.at(-1).reason, 'protocol');
    assert.equal(f.snapshots.length, 0);
    assert.equal(f.events.length, 0);
    f.channel.stop();
  }
});

test('snapshot handler can stop the channel without a stale connected status', async () => {
  let channel;
  const f = fixture({ onSnapshot: () => channel.stop() }); channel = f.channel;
  channel.start(); const socket = await f.openLatest(); socket.receive(frame());
  assert.equal(f.statuses.at(-1).state, 'idle');
  assert.equal(f.clock.jobs.size, 0);
});
