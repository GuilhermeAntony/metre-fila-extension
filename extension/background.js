import { SITE_ORIGIN, RECOVERY_MS } from './config.js';
import { getSnapshot } from './lib/api.js';
import { preferences } from './lib/protocol.js';
import { PollTimer } from './lib/poll-timer.js';
import { QueueMonitor } from './lib/monitor.js';

let monitor;
let effects = Promise.resolve();
function effect(work) {
  const result = effects.then(work);
  effects = result.catch(() => {});
  return result;
}
const granted = () => chrome.permissions.contains({ permissions: ['notifications'] });
const safe = promise => promise.catch(() => {}); // Never log response bodies or identifiers.

// These caches live only for this worker. Update them only after a successful effect.
const persistedSession = new Map();
const actionState = {};
async function saveChangedSession(data) {
  const changed = Object.entries(data)
    .map(([key, value]) => ({ key, value, serialized: JSON.stringify(value) }))
    .filter(({ key, serialized }) => persistedSession.get(key) !== serialized);
  if (!changed.length) return;
  await chrome.storage.session.set(Object.fromEntries(changed.map(({ key, value }) => [key, value])));
  for (const { key, serialized } of changed) persistedSession.set(key, serialized);
}

async function updateAction(state) {
  const position = state.connection === 'connected' ? state.snapshot?.position : null;
  const next = {
    text: position != null ? (position > 99 ? '99+' : String(position)) : '',
    color: '#c2461a',
    title: position != null ? `Metre — ${position}ª posição fixa` : 'Metre — Sem posição sincronizada',
  };
  const setters = { text: 'setBadgeText', color: 'setBadgeBackgroundColor', title: 'setTitle' };
  for (const [key, value] of Object.entries(next)) {
    if (actionState[key] === value) continue;
    await chrome.action[setters[key]]({ [key]: value });
    actionState[key] = value;
  }
}

function refreshIfDue() {
  if (monitor.session.enabled && Date.now() >= monitor.session.nextPollAt) return monitor.refresh();
}
const pollTimer = new PollTimer(() => safe(ready.then(refreshIfDue)));

const ready = (async () => {
  await Promise.all([
    chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
    chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  ]);
  const [saved, local] = await Promise.all([
    chrome.storage.session.get('monitorSession'), chrome.storage.local.get(['preferences', 'monitoringEnabled'])
  ]);
  const prefs = preferences(local.preferences);
  if (!await granted()) { prefs.notifyTurn = false; prefs.notifyChanges = false; }
  let savedEnabled = local.monitoringEnabled === true;
  // A nonpersonal opt-in survives browser restart. No identity or position does.
  const previousSession = saved.monitorSession ?? (savedEnabled ? { enabled: true } : undefined);
  monitor = new QueueMonitor({ api: getSnapshot, saved: previousSession, prefs, io: {
    save(session, publicState, epoch) {
      const data = structuredClone({ monitorSession: session, publicState });
      return effect(async () => {
        if (epoch !== monitor.epoch) return;
        data.publicState.notificationsGranted = await granted();
        if (epoch !== monitor.epoch) return;
        await saveChangedSession(data);
        if (savedEnabled !== data.monitorSession.enabled) {
          await chrome.storage.local.set({ monitoringEnabled: data.monitorSession.enabled });
          savedEnabled = data.monitorSession.enabled;
        }
        await updateAction(data.publicState);
      });
    },
    clearNotifications(epoch = monitor.epoch) {
      return effect(async () => {
        if (epoch === monitor.epoch && await granted()) await chrome.notifications.clear('metre-fila');
      });
    },
    notify(kind, epoch) {
      return effect(async () => {
        if (epoch !== monitor.epoch || !await granted() || monitor.prefs.muted) return;
        if (epoch !== monitor.epoch) return;
        await chrome.notifications.create('metre-fila', {
          type: 'basic', iconUrl: 'icons/logo.png',
          title: kind === 'turn' ? 'É sua vez na fila' : 'Sua fila foi atualizada',
          message: kind === 'turn' ? 'O Metre informou que você é o próximo a pegar atendimento. Abra o site.' : 'Sua posição fixa ou seu status mudou. Confira no Metre.',
          priority: kind === 'turn' ? 2 : 0,
          silent: monitor.prefs.muted
        });
      }).catch(() => {}); // OS/permission denial must never break monitoring.
    },
    schedule(at, epoch = monitor.epoch) {
      return effect(async () => {
        if (epoch !== monitor.epoch) return;
        pollTimer.schedule(at);
        await chrome.alarms.clear('queue-sync');
        if (at === null) await chrome.alarms.clear('queue-recovery');
        else {
          await chrome.alarms.create('queue-sync', { when: Math.max(Date.now() + RECOVERY_MS, at) });
          if (!await chrome.alarms.get('queue-recovery')) await chrome.alarms.create('queue-recovery', { periodInMinutes: RECOVERY_MS / 60_000 });
        }
      });
    }
  } });
  // Alarms are checked on EVERY worker boot; they can disappear across browser restarts.
  if (monitor.session.enabled) await chrome.alarms.create('queue-recovery', { periodInMinutes: RECOVERY_MS / 60_000 });
  else { await chrome.alarms.clear('queue-sync'); await chrome.alarms.clear('queue-recovery'); }
  await monitor.publish();
})();

function isPopup(sender) {
  return sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('popup.html');
}
function isLogin(sender) {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab || !sender.url) return false;
  try { const u = new URL(sender.url); return u.origin === SITE_ORIGIN && ['/login', '/login/'].includes(u.pathname); } catch { return false; }
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  if (message.type === 'SITE_LOGIN' ? !isLogin(sender) : !isPopup(sender)) return false;
  (async () => {
    await ready;
    switch (message.type) {
      case 'GET_STATE': await monitor.refresh({ hide: true }); break;
      case 'CONNECT': await monitor.connect(); break;
      case 'REFRESH': await monitor.refresh({ hide: true }); break;
      case 'DISCONNECT': await monitor.disconnect(); break;
      case 'SITE_LOGIN': await monitor.disconnect('expired', 'Entre no site e conecte novamente para confirmar a conta atual.'); break;
      case 'OPEN_SITE': await chrome.tabs.create({ url: SITE_ORIGIN + '/' }); break;
      case 'SET_PREFS': {
        const prefs = preferences({ ...monitor.prefs, ...message.prefs });
        if (!await granted()) { prefs.notifyTurn = false; prefs.notifyChanges = false; }
        await chrome.storage.local.set({ preferences: prefs });
        await monitor.setPreferences(prefs); break;
      }
      default: return { ok: false, error: 'Ação inválida.' };
    }
    return { ok: true, state: { ...monitor.publicState(), notificationsGranted: await granted() } };
  })().then(respond, () => respond({ ok: false, error: 'Não foi possível completar a ação. Tente novamente.' }));
  return true;
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (!['queue-sync', 'queue-recovery'].includes(alarm.name)) return;
  safe(ready.then(refreshIfDue));
});
chrome.runtime.onStartup.addListener(() => { safe(ready); });
chrome.runtime.onInstalled.addListener(() => { safe(ready); });
chrome.permissions.onRemoved.addListener(permissions => {
  if (permissions.permissions?.includes('notifications')) safe(ready.then(async () => {
    const prefs = { ...monitor.prefs, notifyChanges: false, notifyTurn: false };
    await chrome.storage.local.set({ preferences: prefs });
    await monitor.setPreferences(prefs);
  }));
});
// Register listeners synchronously, including when notification permission is absent.
chrome.notifications?.onClicked.addListener(id => {
  if (id === 'metre-fila') safe(chrome.tabs.create({ url: SITE_ORIGIN + '/' }));
});
safe(ready.then(() => monitor.session.enabled ? monitor.refresh() : undefined));
