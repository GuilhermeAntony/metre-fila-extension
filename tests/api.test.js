import test from 'node:test';
import assert from 'node:assert/strict';
import { getSnapshot } from '../extension/lib/api.js';
import { QUEUE_URL } from '../extension/config.js';

// All identities and queue values in this file are synthetic test fixtures.
const fixture = () => ({ version: 1, viewer: { id: 'fixture-user', agentId: 'fixture-agent', role: 'support' }, agents: [{ id: 'fixture-agent', queuePosition: 0, status: 'available' }], turnAlert: { shouldAlert: false, key: null } });
test('verified GET uses browser session, no cookie extraction, no redirects and no cache', async () => {
  const result = await getSnapshot({ fetchImpl: async (url, options) => {
    assert.equal(url, QUEUE_URL); assert.equal(options.credentials, 'include');
    assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'error'); assert.equal(options.cache, 'no-store');
    assert.deepEqual(options.headers, { Accept: 'application/json' }); return Response.json(fixture());
  } });
  assert.equal(result.subject, 'fixture-user'); assert.equal(result.position, 1);
});
test('401 and 403 expire; 429 and 503 preserve Retry-After', async () => {
  for (const status of [401, 403, 429, 503]) {
    await assert.rejects(getSnapshot({ fetchImpl: async () => new Response('', { status, headers: { 'Retry-After': '120' } }) }), error => {
      assert.equal(error.kind, status < 429 ? 'expired' : 'limited');
      assert.equal(error.waitMs, status < 429 ? 0 : 120000); return true;
    });
  }
});
test('network loss does not include private error messages', async () => {
  await assert.rejects(getSnapshot({ fetchImpl: async () => { throw new Error('SECRET fixture'); } }), e => e.kind === 'offline' && !e.message.includes('SECRET'));
});
test('cancellation is separate from offline', async () => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(getSnapshot({ signal: controller.signal, fetchImpl: async () => { throw new Error('aborted'); } }), e => e.kind === 'cancelled');
});
test('rejects HTML/login redirects, malformed JSON, missing identity and oversized response', async () => {
  for (const response of [new Response('<h1>Login</h1>', { headers: { 'Content-Type': 'text/html' } }), new Response('{broken', { headers: { 'Content-Type': 'application/json' } }), Response.json({}), Response.json({ padding: 'x'.repeat(2_000_001) })]) {
    await assert.rejects(getSnapshot({ fetchImpl: async () => response }), e => e.kind === 'contract');
  }
});

test('rejected responses cancel unread bodies and retain HTTP classification if cancellation fails', async () => {
  for (const status of [200, 401, 403, 429, 503, 500]) {
    for (const cancellationFails of [false, true]) {
      let cancelled = false;
      const body = new ReadableStream({ cancel() {
        cancelled = true;
        if (cancellationFails) throw new Error('synthetic transport failure');
      } });
      const response = new Response(body, { status, headers: { 'Content-Type': 'text/html', 'Retry-After': '120' } });
      const kind = status === 200 ? 'contract' : status < 429 ? 'expired' : status === 500 ? 'server' : 'limited';
      await assert.rejects(getSnapshot({ fetchImpl: async () => response }), error => error.kind === kind);
      assert.equal(cancelled, true);
    }
  }
});

test('oversized stream remains a contract error if cancellation fails', async () => {
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(2_000_001)); },
    cancel() { throw new TypeError('synthetic transport failure'); },
  });
  const response = new Response(body, { headers: { 'Content-Type': 'application/json' } });
  await assert.rejects(getSnapshot({ fetchImpl: async () => response }), error => error.kind === 'contract');
  assert.equal(body.locked, false);
});
