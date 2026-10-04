import test from 'node:test';
import assert from 'node:assert/strict';
import { PollTimer } from '../extension/lib/poll-timer.js';

function harness() {
  let now = 0, sequence = 0, calls = 0;
  const pending = new Map();
  const timer = new PollTimer(() => calls++, {
    now: () => now,
    timers: {
      setTimeout(callback, delay) { const id = ++sequence; pending.set(id, { callback, delay }); return id; },
      clearTimeout(id) { pending.delete(id); },
    },
  });
  return { timer, pending, calls: () => calls, advance: ms => { now += ms; },
    fire() { const [id, task] = pending.entries().next().value; pending.delete(id); task.callback(); } };
}

test('replacing and cancelling deadlines invalidate even already queued callbacks', () => {
  const h = harness();
  h.timer.schedule(10_000);
  const stale = [...h.pending.values()][0].callback;
  h.timer.schedule(20_000);
  h.advance(10_000); stale();
  assert.equal(h.calls(), 0);
  assert.equal(h.pending.size, 1);
  const cancelled = [...h.pending.values()][0].callback;
  h.timer.schedule(null);
  h.advance(10_000); cancelled();
  assert.equal(h.calls(), 0);
  assert.equal(h.pending.size, 0);
});

test('long server deadlines are bounded by timer capacity and never run early', () => {
  const h = harness(), max = 2 ** 31 - 1;
  h.timer.schedule(max + 10_000);
  assert.equal([...h.pending.values()][0].delay, max);
  h.advance(max); h.fire();
  assert.equal(h.calls(), 0);
  assert.equal([...h.pending.values()][0].delay, 10_000);
  h.advance(10_000); h.fire();
  assert.equal(h.calls(), 1);
  assert.equal(h.pending.size, 0);
});

test('waking late executes once instead of replaying missed intervals', () => {
  const h = harness();
  h.timer.schedule(10_000);
  h.advance(90_000); h.fire();
  assert.equal(h.calls(), 1);
  assert.equal(h.pending.size, 0);
});
