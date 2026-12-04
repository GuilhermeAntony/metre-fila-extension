import test from 'node:test';
import assert from 'node:assert/strict';
import { SITE_ORIGIN, QUEUE_URL } from '../extension/config.js';

// Browser integration simulation only. No real Chrome profile, account or endpoint is used.
let importSequence = 0;
function event() {
  const listeners = [];
  return { listeners, addListener(fn) { listeners.push(fn); }, emit(...args) { return listeners.map(fn => fn(...args)); } };
}
function apiBody(version = 1, overrides = {}) {
  return {
    version, viewer: { id: 'synthetic-user-A', agentId: 'synthetic-agent-A', role: 'support' },
    agents: [{ id: 'synthetic-agent-A', queuePosition: 2, status: 'available' },
      { id: 'synthetic-other-agent', queuePosition: 99, status: 'busy', name: 'SYNTHETIC_PRIVATE_OTHER_PERSON' }],
    history: [{ name: 'SYNTHETIC_PRIVATE_HISTORY' }],
    turnAlert: { shouldAlert: false, key: null },
    ...overrides,
  };
}
function savedSession() {
  return {
    enabled: true, subject: 'synthetic-user-A',
    snapshot: { subject: 'synthetic-user-A', version: 4, position: 3, status: 'available', shouldAlert: false, alertKey: null },
    seen: [], lastSync: 1_800_000_000_000, nextAllowedAt: 0, nextPollAt: 0, attempts: 0,
  };
}
async function drain() {
  for (let n = 0; n < 3; n += 1) await new Promise(resolve => setImmediate(resolve));
}
async function boot(t, options = {}) {
  const originals = { chrome: globalThis.chrome, fetch: globalThis.fetch, now: Date.now, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const f = {
    now: 1_800_000_100_000, permission: options.permission ?? false,
    local: structuredClone(options.local ?? {}), session: structuredClone(options.session ?? {}),
    body: options.body ?? apiBody(), status: 200, fetchError: null, fetchGate: null,
    fetches: [], storageWrites: [], accessLevels: [], alarms: new Map(), badges: [], titles: [],
    audioMessages: [], audioContexts: [], audioCreates: [], notifications: [], clears: [], openedTabs: [], colors: [], storageReads: [], timers: new Map(), timerSequence: 0,
  };
  function storage(area) {
    return {
      async setAccessLevel(details) { f.accessLevels.push({ area, ...details }); },
      async get(key) {
        f.storageReads.push({ area, key });
        const keys = Array.isArray(key) ? key : [key];
        return structuredClone(Object.fromEntries(keys.filter(item => Object.hasOwn(f[area], item)).map(item => [item, f[area][item]])));
      },
      async set(data) { f.storageWrites.push({ area, data: structuredClone(data) }); Object.assign(f[area], structuredClone(data)); },
    };
  }
  const chrome = {
    runtime: { id: 'synthetic-extension', getURL: path => `chrome-extension://synthetic-extension/${path}`,
      async getContexts() { return f.audioContexts; },
      async sendMessage(message) { f.audioMessages.push(message); return { ok: true }; },
      onMessage: event(), onStartup: event(), onInstalled: event() },
    offscreen: { async createDocument(value) { f.audioCreates.push(value); f.audioContexts = [{ documentUrl: chrome.runtime.getURL('offscreen.html') }]; } },
    storage: { local: storage('local'), session: storage('session') },
    permissions: { async contains() { return f.permission; }, onRemoved: event() },
    action: {
      async setBadgeText(value) { f.badges.push(value.text); },
      async setBadgeBackgroundColor(value) { f.colors.push(value.color); }, async setTitle(value) { f.titles.push(value.title); },
    },
    alarms: { onAlarm: event(), async create(name, data) { f.alarms.set(name, structuredClone(data)); },
      async get(name) { return f.alarms.get(name); },
      async clear(name) { return f.alarms.delete(name); } },
    tabs: { async create(value) { f.openedTabs.push(value); return { id: f.openedTabs.length }; } },
  };
  if (!options.notificationsAbsent) chrome.notifications = {
    onClicked: event(), async clear(id) { f.clears.push(id); return true; },
    async create(id, value) { f.notifications.push({ id, ...value }); return id; },
  };
  f.chrome = chrome;
  f.popupSender = { id: chrome.runtime.id, url: chrome.runtime.getURL('popup.html') };
  f.loginSender = { id: chrome.runtime.id, url: SITE_ORIGIN + '/login', frameId: 0, tab: { id: 11 } };
  f.send = (message, sender = f.popupSender) => new Promise(resolve => {
    const listener = chrome.runtime.onMessage.listeners[0];
    const accepted = listener(message, sender, response => resolve({ accepted: true, ...response }));
    if (accepted !== true) resolve({ accepted: false });
  });
  f.alarm = async (name = 'queue-recovery') => { chrome.alarms.onAlarm.emit({ name }); await drain(); };
  f.advance = async ms => {
    f.now += ms;
    const due = [...f.timers.entries()].filter(([, timer]) => timer.at <= f.now);
    for (const [id, timer] of due) {
      if (!f.timers.delete(id)) continue;
      timer.callback();
    }
    await drain();
  };
  globalThis.setTimeout = (callback, delay) => {
    const id = ++f.timerSequence;
    f.timers.set(id, { callback, at: f.now + delay });
    return id;
  };
  globalThis.clearTimeout = id => f.timers.delete(id);
  globalThis.chrome = chrome;
  Date.now = () => f.now;
  globalThis.fetch = async (url, init) => {
    f.fetches.push({ url, init });
    if (f.fetchGate) await f.fetchGate;
    if (f.fetchError) throw f.fetchError;
    return f.status === 200 ? Response.json(structuredClone(f.body)) : new Response('', { status: f.status });
  };
  t.after(async () => {
    await drain();
    globalThis.chrome = originals.chrome;
    globalThis.fetch = originals.fetch;
    Date.now = originals.now;
    globalThis.setTimeout = originals.setTimeout;
    globalThis.clearTimeout = originals.clearTimeout;
  });
  if (options.beforeImport) options.beforeImport(f);
  await import(`../extension/background.js?synthetic-test=${++importSequence}`);
  await drain();
  return f;
}

test('background cold start uses safe defaults and trusted storage without fetching', async t => {
  const f = await boot(t);
  assert.equal(f.fetches.length, 0);
  assert.deepEqual(f.accessLevels, [
    { area: 'session', accessLevel: 'TRUSTED_CONTEXTS' }, { area: 'local', accessLevel: 'TRUSTED_CONTEXTS' },
  ]);
  assert.deepEqual(f.session.publicState.preferences, { notifyTurn: false, notifyNext: false, notifyChanges: false, notifyConnection: false, muted: false });
  assert.equal(f.session.publicState.snapshot, null);
  assert.equal(f.badges.at(-1), '');
  assert.equal(f.alarms.has('queue-recovery'), false);
  assert.equal(f.chrome.runtime.onMessage.listeners.length, 1);
});

test('optional notifications API can be absent while denied without preventing monitor use', async t => {
  const f = await boot(t, { notificationsAbsent: true, permission: false,
    local: { preferences: { notifyTurn: true, notifyChanges: true, muted: false } } });
  const result = await f.send({ type: 'CONNECT' });
  assert.equal(result.ok, true);
  assert.equal(result.state.connection, 'connected');
  assert.equal(result.state.notificationsGranted, false);
  assert.equal(result.state.preferences.notifyTurn, false);
  assert.equal(result.state.preferences.notifyChanges, false);
  assert.equal(f.fetches.length, 1);
});

test('only exact extension popup sender can read state or invoke actions', async t => {
  const f = await boot(t);
  for (const sender of [
    {}, { id: 'different-extension', url: f.popupSender.url },
    { id: f.chrome.runtime.id, url: SITE_ORIGIN + '/' },
    { id: f.chrome.runtime.id, url: f.popupSender.url + '?spoof' },
    { id: f.chrome.runtime.id, url: 'https://attacker.example.test/popup.html' },
  ]) {
    for (const type of ['GET_STATE', 'CONNECT', 'REFRESH', 'DISCONNECT', 'SET_PREFS', 'OPEN_SITE']) {
      assert.deepEqual(await f.send({ type }, sender), { accepted: false });
    }
  }
  for (const message of [null, [], 'GET_STATE']) assert.deepEqual(await f.send(message), { accepted: false });
  assert.equal(f.fetches.length, 0);
  assert.equal(f.openedTabs.length, 0);
  assert.equal((await f.send({ type: 'UNKNOWN' })).ok, false);
});

test('login guard accepts only same-extension top-frame verified login URL', async t => {
  const f = await boot(t); await f.send({ type: 'CONNECT' });
  assert.equal(f.badges.at(-1), '3');
  for (const sender of [
    { ...f.loginSender, frameId: 1 }, { ...f.loginSender, tab: undefined },
    { ...f.loginSender, id: 'another-extension' }, { ...f.loginSender, url: SITE_ORIGIN + '/login-spoof' },
    { ...f.loginSender, url: 'https://attacker.example.test/login' }, f.popupSender,
  ]) assert.deepEqual(await f.send({ type: 'SITE_LOGIN' }, sender), { accepted: false });
  const result = await f.send({ type: 'SITE_LOGIN' }, f.loginSender);
  assert.equal(result.ok, true);
  assert.equal(result.state.connection, 'expired');
  assert.equal(result.state.snapshot, null);
  assert.equal(f.session.monitorSession.subject, null);
  assert.equal(f.session.monitorSession.snapshot, null);
  assert.equal(f.badges.at(-1), '!');
  assert.equal(f.alarms.has('queue-sync'), false);
  assert.equal(f.alarms.has('queue-recovery'), false);
});

test('connect stores only own projected state and never puts identity in local preferences', async t => {
  const f = await boot(t);
  const result = await f.send({ type: 'CONNECT' });
  assert.equal(result.state.snapshot.position, 3);
  assert.equal(f.fetches[0].url, QUEUE_URL);
  assert.equal(f.fetches[0].init.credentials, 'include');
  assert.equal(f.session.monitorSession.subject, 'synthetic-user-A');
  assert.deepEqual(Object.keys(f.session.publicState.snapshot).sort(), ['position', 'shouldAlert', 'status']);
  assert.equal(JSON.stringify(f.session).includes('SYNTHETIC_PRIVATE_'), false);
  assert.deepEqual(f.local, { monitoringEnabled: true });
  await f.send({ type: 'SET_PREFS', prefs: { muted: true, subject: 'injected', secret: 'injected', notifyTurn: true } });
  assert.deepEqual(f.local, { monitoringEnabled: true, preferences: { muted: true, notifyTurn: false, notifyNext: false, notifyChanges: false, notifyConnection: false } });
  assert.equal(JSON.stringify(f.session.publicState).includes('synthetic-user-A'), false);
});

test('badge is capped for large positions and cleared on logout with session data', async t => {
  const f = await boot(t, { permission: true, body: apiBody(1, {
    agents: [{ id: 'synthetic-agent-A', queuePosition: 150, status: 'available' }],
  }) });
  await f.send({ type: 'CONNECT' });
  assert.equal(f.badges.at(-1), '99+');
  assert.match(f.titles.at(-1), /151ª posição fixa/u);
  await f.send({ type: 'DISCONNECT' });
  assert.equal(f.badges.at(-1), '');
  assert.equal(f.session.publicState.snapshot, null);
  assert.equal(f.session.monitorSession.subject, null);
  assert.equal(f.session.monitorSession.enabled, false);
  assert.equal(f.local.monitoringEnabled, false);
  assert.ok(f.clears.includes('metre-fila'));
});

test('alarm updates queue and sends one notification with no popup present', async t => {
  const f = await boot(t, { permission: true,
    local: { preferences: { notifyTurn: true, notifyChanges: true, muted: false } } });
  await f.send({ type: 'CONNECT' });
  assert.equal(f.notifications.length, 0);
  // The popup takes no further part; alarm listeners drive the worker directly.
  f.now += 30_000;
  f.body = apiBody(2, { agents: [{ id: 'synthetic-agent-A', queuePosition: 0, status: 'available' }],
    turnAlert: { shouldAlert: true, key: 'synthetic-turn-2' } });
  await f.alarm();
  assert.equal(f.fetches.length, 2);
  assert.equal(f.badges.at(-1), 'VEZ');
  assert.equal(f.notifications.length, 1);
  assert.equal(f.notifications[0].id, 'metre-fila');
  assert.equal(f.notifications[0].title, 'É sua vez na fila');
  f.now += 30_000; await f.alarm('queue-sync');
  assert.equal(f.notifications.length, 1);
  assert.equal(f.fetches.length, 3);
  const before = f.fetches.length;
  await f.alarm('unrelated');
  assert.equal(f.fetches.length, before);
});

test('worker restart hides saved position before fresh account verification and rebuilds alarms', async t => {
  let release;
  const f = await boot(t, { session: { monitorSession: savedSession(), publicState: { snapshot: { position: 3 } } },
    body: apiBody(5), beforeImport(fixture) { fixture.fetchGate = new Promise(resolve => { release = resolve; }); } });
  assert.equal(f.session.publicState.snapshot, null);
  assert.equal(f.badges.at(-1), '');
  assert.equal(f.fetches.length, 1);
  assert.ok(f.alarms.has('queue-recovery'));
  release(); await drain();
  assert.equal(f.session.publicState.connection, 'connected');
  assert.equal(f.session.publicState.snapshot.position, 3);
  assert.equal(f.badges.at(-1), '3');
  assert.ok(f.alarms.has('queue-sync'));
});

test('worker restart with another account clears both cached data and badge', async t => {
  const f = await boot(t, { session: { monitorSession: savedSession() }, body: apiBody(5, {
    viewer: { id: 'synthetic-user-B', agentId: 'synthetic-agent-B', role: 'support' },
    agents: [{ id: 'synthetic-agent-B', queuePosition: 7, status: 'busy' }],
  }) });
  assert.equal(f.session.publicState.connection, 'disconnected');
  assert.equal(f.session.publicState.snapshot, null);
  assert.equal(f.session.monitorSession.subject, null);
  assert.equal(f.session.monitorSession.snapshot, null);
  assert.equal(f.badges.at(-1), '');
  assert.equal(f.notifications.length, 0);
  assert.equal(f.alarms.has('queue-sync'), false);
});

test('401 during an alarm expires session and removes visible private data', async t => {
  const f = await boot(t); await f.send({ type: 'CONNECT' });
  f.now += 30_000; f.status = 401; await f.alarm();
  assert.equal(f.session.publicState.connection, 'expired');
  assert.equal(f.session.monitorSession.enabled, false);
  assert.equal(f.session.monitorSession.subject, null);
  assert.equal(f.session.publicState.snapshot, null);
  assert.equal(f.badges.at(-1), '!');
});

test('permission removal disables notification preferences in active worker', async t => {
  const f = await boot(t, { permission: true,
    local: { preferences: { notifyTurn: true, notifyChanges: true, muted: false } } });
  await f.send({ type: 'CONNECT' });
  f.permission = false;
  f.chrome.permissions.onRemoved.emit({ permissions: ['notifications'] }); await drain();
  assert.equal(f.session.publicState.preferences.notifyTurn, false);
  assert.equal(f.session.publicState.preferences.notifyChanges, false);
  f.now += 30_000;
  f.body = apiBody(2, { turnAlert: { shouldAlert: true, key: 'synthetic-later-turn' } });
  await f.alarm();
  assert.equal(f.notifications.length, 0);
});

test('opening site and notification clicks use only the verified fixed origin', async t => {
  const f = await boot(t, { permission: true });
  await f.send({ type: 'OPEN_SITE', url: 'https://attacker.example.test/' });
  f.chrome.notifications.onClicked.emit('unrelated');
  f.chrome.notifications.onClicked.emit('metre-fila');
  await drain();
  assert.deepEqual(f.openedTabs, [{ url: SITE_ORIGIN + '/' }, { url: SITE_ORIGIN + '/' }]);
});

test('full browser restart resumes explicit opt-in with a new quiet snapshot, no personal disk cache', async t => {
  const f = await boot(t, { permission: true, local: { monitoringEnabled: true,
    preferences: { notifyTurn: true, notifyChanges: true, muted: false } },
    body: apiBody(8, { viewer: { id: 'synthetic-user-B', agentId: 'synthetic-agent-B', role: 'support' },
      agents: [{ id: 'synthetic-agent-B', queuePosition: 5, status: 'busy' }],
      turnAlert: { shouldAlert: true, key: 'synthetic-existing-call-B' } }) });
  assert.equal(f.fetches.length, 1);
  assert.equal(f.session.publicState.connection, 'connected');
  assert.equal(f.session.publicState.snapshot.position, 6);
  assert.equal(f.session.monitorSession.subject, 'synthetic-user-B');
  assert.equal(f.notifications.length, 0);
  assert.equal(JSON.stringify(f.local).includes('synthetic'), false);
});

test('login invalidation is not blocked by the initial recovery request', async t => {
  let release;
  const f = await boot(t, { session: { monitorSession: savedSession() }, body: apiBody(5),
    beforeImport(fixture) { fixture.fetchGate = new Promise(resolve => { release = resolve; }); } });
  assert.equal(f.fetches.length, 1);
  const result = await f.send({ type: 'SITE_LOGIN' }, f.loginSender);
  assert.equal(result.state.connection, 'expired');
  release(); await drain();
  assert.equal(f.session.publicState.connection, 'expired');
  assert.equal(f.session.publicState.snapshot, null);
  assert.equal(f.badges.at(-1), '!');
  assert.equal(f.local.monitoringEnabled, false);
});

test('unchanged disconnected reads perform no writes or action updates', async t => {
  const f = await boot(t);
  const writes = f.storageWrites.length;
  for (let index = 0; index < 10; index++) {
    assert.equal((await f.send({ type: 'GET_STATE' })).state.connection, 'disconnected');
  }
  assert.equal(f.storageWrites.length, writes);
  assert.equal(f.badges.length, 1);
  assert.equal(f.titles.length, 1);
  assert.equal(f.colors.length, 1);
  assert.equal(f.storageReads.filter(read => read.area === 'local').length, 1);
  assert.equal(f.fetches.length, 0);
});

test('preference updates preserve position without rewriting monitor state or badge', async t => {
  const f = await boot(t);
  await f.send({ type: 'CONNECT' });
  const writes = f.storageWrites.length, badges = f.badges.length, titles = f.titles.length;
  await f.send({ type: 'SET_PREFS', prefs: { muted: true } });
  const sessionWrites = f.storageWrites.slice(writes).filter(write => write.area === 'session');
  assert.equal(sessionWrites.length, 1);
  assert.deepEqual(Object.keys(sessionWrites[0].data), ['publicState']);
  assert.equal(f.session.monitorSession.snapshot.position, 3);
  assert.equal(f.badges.length, badges);
  assert.equal(f.titles.length, titles);
  assert.equal(f.colors.length, 1);
});

test('failed session writes are retried rather than cached as successful', async t => {
  const f = await boot(t);
  const originalSet = f.chrome.storage.session.set;
  let failures = 1;
  f.chrome.storage.session.set = async data => {
    if (failures-- > 0) throw new Error('synthetic storage failure');
    return originalSet(data);
  };
  assert.equal((await f.send({ type: 'SET_PREFS', prefs: { muted: true } })).ok, false);
  assert.equal(f.session.publicState.preferences.muted, false);
  assert.equal((await f.send({ type: 'SET_PREFS', prefs: { muted: true } })).ok, true);
  assert.equal(f.session.publicState.preferences.muted, true);
});

test('active worker polls every ten seconds without popup or alarm events', async t => {
  const f = await boot(t);
  await f.send({ type: 'CONNECT' });
  await f.advance(9_999);
  assert.equal(f.fetches.length, 1);
  await f.advance(1);
  assert.equal(f.fetches.length, 2);
  await f.advance(10_000);
  assert.equal(f.fetches.length, 3);
  assert.equal(f.timers.size, 1);
  assert.equal(f.alarms.get('queue-recovery').periodInMinutes, 0.5);
  assert.ok(f.alarms.get('queue-sync').when >= f.now + 30_000);
  await f.send({ type: 'DISCONNECT' });
  assert.equal(f.timers.size, 0);
  await f.advance(60_000);
  await f.alarm();
  assert.equal(f.fetches.length, 3);
});

test('timer and recovery alarm share slow requests without catch-up bursts', async t => {
  const f = await boot(t);
  await f.send({ type: 'CONNECT' });
  let release;
  f.fetchGate = new Promise(resolve => { release = resolve; });
  await f.advance(10_000);
  await f.advance(30_000);
  await f.alarm();
  assert.equal(f.fetches.length, 2);
  release(); await drain();
  f.fetchGate = null;
  await f.advance(9_999);
  assert.equal(f.fetches.length, 2);
  await f.advance(1);
  assert.equal(f.fetches.length, 3);
});

test('server errors keep backoff instead of retrying at the normal ten-second rate', async t => {
  const f = await boot(t);
  await f.send({ type: 'CONNECT' });
  f.status = 503;
  await f.advance(10_000);
  const deadline = f.session.monitorSession.nextAllowedAt;
  assert.ok(deadline >= f.now + 24_000);
  await f.advance(10_000);
  await f.alarm();
  assert.equal(f.fetches.length, 2);
  f.status = 200;
  await f.advance(deadline - f.now);
  assert.equal(f.fetches.length, 3);
  assert.equal(f.session.publicState.connection, 'connected');
});

test('opening popup during the poll interval keeps connection and position', async t => {
  const f = await boot(t);
  await f.send({ type: 'CONNECT' });
  const result = await f.send({ type: 'GET_STATE' });
  assert.equal(result.state.connection, 'connected');
  assert.equal(result.state.snapshot.position, 3);
  assert.equal(f.fetches.length, 1);
  assert.equal(f.badges.at(-1), '3');
});

test('slow background query keeps validated badge until failure is confirmed', async t => {
  const f = await boot(t);
  await f.send({ type: 'CONNECT' });
  let release;
  f.fetchGate = new Promise(resolve => { release = resolve; });
  await f.advance(10_000);
  assert.equal(f.session.publicState.connection, 'connected');
  assert.equal(f.badges.at(-1), '3');
  f.fetchError = new TypeError('synthetic offline');
  release(); await drain();
  assert.equal(f.session.publicState.connection, 'offline');
  assert.equal(f.badges.at(-1), '!');
  assert.equal(f.session.publicState.snapshot, null);
});

test('connection outage notifies with sound once, resumes and can alert on a new outage', async t => {
  const f = await boot(t, { permission: true, local: { preferences: { notifyConnection: true } } });
  await f.send({ type: 'CONNECT' });
  f.fetchError = new TypeError('synthetic offline');
  await f.advance(10_000);
  assert.equal(f.notifications.length, 1);
  assert.match(f.notifications[0].message, /SEM SINCRONIZAÇÃO/);
  assert.equal(f.notifications[0].requireInteraction, true);
  assert.equal(f.audioCreates.length, 1);
  assert.deepEqual(f.audioCreates[0].reasons, ['AUDIO_PLAYBACK']);
  assert.equal(f.audioMessages.filter(x => x.type === 'PLAY_AUDIO').length, 1);
  await f.advance(f.session.monitorSession.nextPollAt - f.now);
  assert.equal(f.notifications.length, 1);
  f.fetchError = null;
  await f.advance(f.session.monitorSession.nextPollAt - f.now);
  assert.equal(f.session.publicState.connection, 'connected');
  f.fetchError = new TypeError('synthetic offline again');
  await f.advance(10_000);
  assert.equal(f.notifications.length, 2);
  assert.equal(f.audioCreates.length, 1);
  await f.send({ type: 'SET_PREFS', prefs: { muted: true } });
  assert.equal(f.audioMessages.at(-1).type, 'STOP_AUDIO');
});

test('expired session shows warning and sound without retrying rejected credentials', async t => {
  const f = await boot(t, { permission: true, local: { preferences: { notifyConnection: true } } });
  await f.send({ type: 'CONNECT' });
  f.status = 401; await f.advance(10_000);
  assert.equal(f.session.publicState.connection, 'expired');
  assert.equal(f.badges.at(-1), '!');
  assert.equal(f.session.monitorSession.subject, null);
  assert.equal(f.notifications.length, 1);
  assert.match(f.notifications[0].message, /faça login/);
  assert.equal(f.audioMessages.at(-1).type, 'PLAY_AUDIO');
  const count = f.fetches.length;
  await f.advance(60_000); await f.alarm();
  assert.equal(f.fetches.length, count);
});

test('test sound rejects unauthorized sender, denial and mute, reports playback failure', async t => {
  const f = await boot(t);
  assert.equal((await f.send({ type: 'TEST_ALERT' })).ok, false);
  f.permission = true;
  assert.deepEqual(await f.send({ type: 'TEST_ALERT' }, f.loginSender), { accepted: false });
  assert.equal((await f.send({ type: 'TEST_ALERT' })).ok, true);
  await f.send({ type: 'SET_PREFS', prefs: { muted: true } });
  assert.equal((await f.send({ type: 'TEST_ALERT' })).ok, false);
  await f.send({ type: 'SET_PREFS', prefs: { muted: false } });
  f.chrome.runtime.sendMessage = async () => ({ ok: false });
  assert.equal((await f.send({ type: 'TEST_ALERT' })).ok, false);
});

test('muted connection warnings keep badge but do not emit notification or audio', async t => {
  const f = await boot(t, { permission: true, local: { preferences: { notifyConnection: true, muted: true } } });
  await f.send({ type: 'CONNECT' });
  f.fetchError = new TypeError('synthetic offline');
  await f.advance(10_000);
  assert.equal(f.badges.at(-1), '!');
  assert.equal(f.notifications.length, 0);
  assert.equal(f.audioCreates.length, 0);
});

test('restored outage remains deduplicated across worker suspension', async t => {
  const session = savedSession(); session.outageAlerted = true; session.attempts = 1;
  const f = await boot(t, { permission: true, local: { preferences: { notifyConnection: true } },
    session: { monitorSession: session }, beforeImport(f) { f.fetchError = new TypeError('synthetic offline'); } });
  assert.equal(f.session.publicState.connection, 'offline');
  assert.equal(f.notifications.length, 0);
  assert.equal(f.audioCreates.length, 0);
  assert.ok(f.alarms.has('queue-recovery'));
});

test('official rotation updates the badge and sends one opt-in advance notice', async t => {
  const current = { id: 'synthetic-other-agent', name: 'Synthetic B' };
  const next = { id: 'synthetic-agent-A', name: 'Synthetic A' };
  const f = await boot(t, {
    permission: true,
    local: { preferences: { notifyNext: true } },
    body: apiBody(1, { rotation: { current, next: null, previous: null } }),
  });
  await f.send({ type: 'CONNECT' });
  f.body = apiBody(2, { rotation: { current, next, previous: null } });
  f.now += 30_000;
  await f.alarm();
  assert.equal(f.badges.at(-1), 'PRÓX');
  assert.equal(f.session.publicState.snapshot.rotation.next, 'Synthetic A');
  assert.deepEqual(f.notifications.map(item => item.title), ['Você é o próximo da fila']);
  f.now += 30_000;
  await f.alarm();
  assert.equal(f.notifications.length, 1);
  await f.send({ type: 'DISCONNECT' });
  assert.equal(f.badges.at(-1), '');
  assert.equal(f.session.monitorSession.snapshot, null);
});
