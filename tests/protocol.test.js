import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSnapshot, notificationPlan, preferences, ProtocolError,
  retryAfter, retryDelay,
} from '../extension/lib/protocol.js';

// Synthetic fixtures exclusively for unit tests. They are never bundled or used by the extension.
function fixture(overrides = {}) {
  return {
    version: 10,
    viewer: { id: 'fixture-account-a', agentId: 'fixture-agent-a', role: 'support', name: 'Synthetic A' },
    agents: [
      { id: 'fixture-agent-other', queuePosition: 0, status: 'busy', name: 'Synthetic Other' },
      { id: 'fixture-agent-a', queuePosition: 2, status: 'available', name: 'Synthetic A' },
    ],
    turnAlert: { shouldAlert: false, key: null },
    history: [{ privateTestOnly: true }],
    ...overrides,
  };
}

test('projects only the own agent, converts zero-based position and removes team/history/PII', () => {
  assert.deepEqual(normalizeSnapshot(fixture()), {
    subject: 'fixture-account-a', version: 10, position: 3,
    status: 'available', shouldAlert: false, alertKey: null,
  });
});

test('accounts sharing an agent still have distinct authenticated subjects', () => {
  const a = normalizeSnapshot(fixture());
  const b = normalizeSnapshot(fixture({ viewer: { id: 'fixture-account-b', agentId: 'fixture-agent-a', role: 'support' } }));
  assert.notEqual(a.subject, b.subject);
});

test('authenticated identity requires the verified string ID type', () => {
  assert.throws(() => normalizeSnapshot(fixture({ viewer: { id: 0, agentId: 'fixture-agent-a', role: 'support' } })), ProtocolError);
  const string = normalizeSnapshot(fixture({ viewer: { id: '0', agentId: 'fixture-agent-a', role: 'support' } }));
  assert.equal(string.subject, '0');
});

test('administrator without linked agent sees neither another agent nor a fabricated position', () => {
  const normalized = normalizeSnapshot(fixture({ viewer: { id: 'fixture-admin', agentId: null, role: 'admin' } }));
  assert.equal(normalized.subject, 'fixture-admin');
  assert.equal(normalized.position, null);
  assert.equal(normalized.status, null);
  assert.equal(normalized.shouldAlert, false);
});

test('validates shape, identity, versions, own agent, position, status and alert keys', () => {
  const invalid = [
    null, [], {},
    fixture({ version: -1 }), fixture({ version: 1.5 }), fixture({ version: Number.MAX_SAFE_INTEGER + 1 }),
    fixture({ viewer: null }), fixture({ viewer: { agentId: 'fixture-agent-a', role: 'support' } }),
    fixture({ viewer: { id: '', agentId: 'fixture-agent-a', role: 'support' } }),
    fixture({ viewer: { id: 'a'.repeat(257), agentId: 'fixture-agent-a', role: 'support' } }),
    fixture({ viewer: { id: 'a', agentId: null, role: 'support' } }),
    fixture({ viewer: { id: 'a', agentId: null, role: 'unknown' } }),
    fixture({ viewer: { id: 'a', agentId: null, role: 'admin' }, turnAlert: { shouldAlert: true, key: 'synthetic-admin-call' } }),
    fixture({ agents: [] }), fixture({ agents: 'bad' }),
    fixture({ agents: Array(10_001).fill({}) }),
    fixture({ agents: [fixture().agents[1], fixture().agents[1]] }),
    ...[-1, 0.5, 1_000_000, NaN, Infinity].map(queuePosition => fixture({ agents: [{ ...fixture().agents[1], queuePosition }] })),
    fixture({ agents: [{ ...fixture().agents[1], status: 'invented' }] }),
    fixture({ turnAlert: { shouldAlert: 'true', key: 'a' } }),
    fixture({ turnAlert: { shouldAlert: true, key: null } }),
    fixture({ turnAlert: { shouldAlert: true, key: '' } }),
    fixture({ turnAlert: { shouldAlert: true, key: 'a'.repeat(513) } }),
  ];
  for (const [index, raw] of invalid.entries()) {
    assert.throws(() => normalizeSnapshot(raw), ProtocolError, `invalid fixture ${index}`);
  }
});

test('accepts all four verified statuses and position zero as first fixed position', () => {
  for (const status of ['available', 'busy', 'paused', 'away']) {
    const result = normalizeSnapshot(fixture({ agents: [{ id: 'fixture-agent-a', queuePosition: 0, status }] }));
    assert.equal(result.position, 1);
    assert.equal(result.status, status);
  }
});

const prefs = { notifyTurn: true, notifyChanges: true, muted: false };
const previous = { position: 2, status: 'available', shouldAlert: false, alertKey: null };

test('first snapshot is a quiet baseline and consumes existing turn keys', () => {
  const next = { ...previous, shouldAlert: true, alertKey: 'synthetic-turn-1' };
  assert.deepEqual(notificationPlan(null, next, [], prefs, true), { kind: null, seen: ['synthetic-turn-1'] });
});

test('turn notification has priority over simultaneous position/status changes and deduplicates', () => {
  const next = { ...previous, position: 1, shouldAlert: true, alertKey: 'synthetic-turn-2' };
  const first = notificationPlan(previous, next, [], prefs);
  assert.equal(first.kind, 'turn');
  assert.equal(notificationPlan(next, next, first.seen, prefs).kind, null);
  assert.equal(notificationPlan(previous, { ...previous, status: 'busy' }, [], prefs).kind, 'change');
});

test('mute and disabled preference consume calls without replay when enabled later', () => {
  const next = { ...previous, shouldAlert: true, alertKey: 'synthetic-muted-turn' };
  for (const settings of [{ ...prefs, muted: true }, { ...prefs, notifyTurn: false }]) {
    const consumed = notificationPlan(previous, next, [], settings);
    assert.equal(consumed.kind, null);
    assert.equal(notificationPlan(next, next, consumed.seen, prefs).kind, null);
  }
});

test('turn deduplication memory is bounded to the last 128 keys', () => {
  const seen = Array.from({ length: 128 }, (_, index) => `synthetic-${index}`);
  const result = notificationPlan(previous, { ...previous, shouldAlert: true, alertKey: 'synthetic-new' }, seen, prefs);
  assert.equal(result.seen.length, 128);
  assert.equal(result.seen[0], 'synthetic-1');
  assert.equal(result.seen.at(-1), 'synthetic-new');
});

test('preferences project only booleans, with opt-in notification defaults', () => {
  assert.deepEqual(preferences({ notifyTurn: 'yes', notifyChanges: true, muted: false, secret: 'synthetic' }), {
    notifyTurn: false, notifyNext: false, notifyChanges: true, notifyConnection: false, muted: false,
  });
});

test('retry backoff increases, jitters within bounds and is capped', () => {
  assert.equal(retryDelay(1, () => 0), 24_000);
  assert.equal(retryDelay(1, () => 1), 30_000);
  assert.equal(retryDelay(2, () => 1), 60_000);
  assert.equal(retryDelay(99, () => 1), 900_000);
  assert.equal(retryDelay(99, () => 0), 720_000);
});

test('Retry-After accepts seconds and HTTP dates, rejects invalid/elapsed values', () => {
  const now = Date.parse('2026-10-02T12:00:00Z');
  assert.equal(retryAfter('120', now), 120_000);
  assert.equal(retryAfter('Fri, 02 Oct 2026 12:02:00 GMT', now), 120_000);
  assert.equal(retryAfter('Fri, 02 Oct 2026 11:59:00 GMT', now), 0);
  assert.equal(retryAfter('-1', now), 0);
  assert.equal(retryAfter('nonsense', now), 0);
  assert.equal(retryAfter('', now), 0);
});

test('invalid persisted preferences fall back to opt-in defaults', () => {
  for (const value of [null, [], false, 12, 'invalid']) {
    assert.deepEqual(preferences(value), { notifyTurn: false, notifyNext: false, notifyChanges: false, notifyConnection: false, muted: false });
  }
});

test('rotation projects only official names and flags the viewer when next', () => {
  const next = { id: 'fixture-agent-a', name: 'Synthetic A', privateField: 'discard' };
  const current = { id: 'fixture-agent-other', name: 'Synthetic B' };
  const raw = fixture({ rotation: { current, next, previous: null } });
  assert.deepEqual(normalizeSnapshot(raw).rotation, {
    current: 'Synthetic B', next: 'Synthetic A', previous: null, isNext: true,
  });
  assert.equal(normalizeSnapshot(fixture({ rotation: { current: next, next, previous: null } })).rotation.isNext, false);
  assert.equal(normalizeSnapshot(fixture({ rotation: { current, next } })).rotation, undefined);
});

test('advance notice requires an observed transition and yields to a turn alert', () => {
  const settings = { ...prefs, notifyNext: true };
  const before = { ...previous, rotation: { isNext: false } };
  const after = { ...previous, rotation: { isNext: true } };
  assert.equal(notificationPlan(before, after, [], settings).kind, 'next');
  assert.equal(notificationPlan(previous, after, [], settings).kind, null);
  assert.equal(notificationPlan(after, after, [], settings).kind, null);
  assert.equal(notificationPlan(before, after, [], { ...settings, muted: true }).kind, null);
  assert.equal(notificationPlan(before, after, [], prefs).kind, null);
  assert.equal(notificationPlan(before, { ...after, shouldAlert: true, alertKey: 'turn' }, [], settings).kind, 'turn');
});
